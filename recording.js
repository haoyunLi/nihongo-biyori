import { reviewableBeats, rhythmCard, rhythmTypes } from "./rhythm-review.js?v=20";
import {
  dayLabel,
  localDay,
  readBook,
  scheduleRhythm,
  updateBook,
} from "./recall.js?v=20";
import { moraLabels } from "./mora-groups.js";
import { createTimingSession } from "./rhythm-client.js?v=23";
import { renderFeedback } from "./rhythm-feedback.js?v=23";
import { createExcerptPlayer } from "./excerpt-player.js?v=23";

// Only a user gesture inside the open panel starts microphone capture.
const micIcon =
  '<svg class="icon" viewBox="0 0 24 24" aria-hidden="true"><rect x="9" y="2" width="6" height="13" rx="3"/><path d="M5 11a7 7 0 0 0 14 0M12 18v4m-4 0h8"/></svg>';
const limit = 15;

export function recordingButton(
  esc,
  {
    jp,
    kana = "",
    audio = jp,
    learner = false,
    tip = "",
    compact = false,
    zh = "",
    blind = false,
    focusFirst,
    afterRecording = "",
  },
) {
  const title = "跟读录音：" + jp;
  return `<button type="button" class="${compact ? "mic-icon" : "tool record-link"}" data-action="record-open" data-after-recording="${esc(afterRecording)}" data-blind="${blind ? "yes" : ""}" data-focus-first="${Number.isInteger(focusFirst) ? focusFirst : ""}" data-reference="${esc(jp)}" data-reading="${esc(kana)}" data-audio="${esc(audio)}" data-voice="${learner ? "learner" : "narrator"}" data-tip="${esc(tip)}" data-zh="${esc(zh)}" aria-label="${esc(title)}" title="${esc(title)}">${micIcon}${compact ? "" : " 录音对照"}</button>`;
}

export function createRecorder({
  speak,
  stopAudio,
  silence,
  slow,
  notify,
  onRecordedClose,
}) {
  let panel,
    target,
    reviewChoices = [],
    stream,
    recorder,
    clip = "",
    previousClip = "",
    timing,
    excerpt,
    excerptPreferences,
    result,
    previousResult,
    partCapture = null,
    analysisRound = 0,
    timer,
    launch = 0,
    playback = 0,
    endPersonal;
  let state = "idle",
    listening = "",
    trigger = null;
  const el = (selector) => panel.querySelector(selector);
  const sayStatus = (text) => {
    el("[data-record-status]").textContent = text;
  };
  const supported = () =>
    Boolean(
      window.isSecureContext &&
        navigator.mediaDevices?.getUserMedia &&
        window.MediaRecorder,
    );

  function reviewPicker() {
    const box = el("[data-review-beats]"),
      select = el("[data-review-select]");
    box.hidden =
      state !== "idle" ||
      !reviewChoices.length ||
      (target?.blind === "yes" && !clip);
    el("[data-review-fold]").hidden = box.hidden;
    if (box.hidden) return;
    const card = rhythmCard(reviewChoices[select.selectedIndex]);
    const saved = card && readBook().history[card.id]?.due === localDay() + 1;
    const btn = el('[data-rec="save-beat"]');
    btn.disabled = !card || saved;
    btn.textContent = saved ? "已安排明天复习" : "明天再练这拍";
  }
  async function loadReviewChoices(current) {
    let choices;
    try {
      choices = await reviewableBeats(current);
    } catch {
      return;
    }
    if (target !== current) return;
    reviewChoices = choices;
    const select = el("[data-review-select]");
    select.replaceChildren(
      ...choices.map((choice) => {
        const label = moraLabels(choice.kana)
          .slice(choice.first, choice.first + choice.count)
          .join("・");
        return new Option(
          rhythmTypes[choice.type].name +
            " · 第 " +
            (choice.first + 1) +
            (choice.count > 1 ? "–" + (choice.first + choice.count) : "") +
            " 拍「" +
            label +
            "」",
          String(choice.first),
        );
      }),
    );
    syncBeat(
      result?.units?.[excerpt?.selection()?.index]?.first ??
        (current.focusFirst !== "" ? Number(current.focusFirst) : undefined),
    );
    reviewPicker();
  }
  function syncBeat(first) {
    if (reviewChoices.some((c) => c.first === first)) {
      if (el("[data-review-select]").value !== String(first))
        el("[data-review-saved]").textContent = "";
      el("[data-review-select]").value = String(first);
      reviewPicker();
    }
  }
  async function saveBeat() {
    const current = target,
      entry = reviewChoices[el("[data-review-select]").selectedIndex],
      day = localDay();
    if (!entry) return;
    await updateBook(
      (book) => scheduleRhythm(book, entry, day),
      () => notify("本次复习记录暂时只保存在当前页面。"),
    );
    if (target !== current) return;
    reviewPicker();
    el("[data-review-saved]").textContent =
      dayLabel(day + 1) + " 在「今日复习」先读原词句，再换词。";
  }
  function controls() {
    const busy = state !== "idle";
    const blind = target?.blind === "yes" && !clip;
    el('[data-rec="blind-reveal"]').hidden = !blind || busy;
    const reference = el('[data-rec="reference"]');
    const referenceGroup = el(clip && !busy ? ".take-controls" : "[data-capture-tools]");
    if (reference.parentElement !== referenceGroup) referenceGroup.append(reference);
    reference.hidden = blind;
    el("[data-record-kana]").hidden = blind;
    el("[data-record-tip]").hidden = blind;
    reviewPicker();
    el(".take-controls").hidden = !clip || busy;
    panel.toggleAttribute("data-has-take", Boolean(clip));
    el("[data-capture-tools]").hidden = Boolean(clip) && (state === "idle" || partCapture !== null);
    const partBusy = Boolean(partCapture && busy);
    el("[data-rhythm]").hidden = (busy && !partBusy) || !clip;
    excerpt?.captureState(state, partCapture, supported());
    el('[data-rec="capture"]').textContent = partBusy
      ? "重读整句"
      : state === "request"
        ? "正在请求麦克风"
        : state === "recording"
          ? "停止录音"
          : state === "finishing"
            ? "正在整理录音"
            : clip
              ? "重新录音"
              : "开始录音";
    el('[data-rec="capture"]').disabled =
      !supported() || partBusy || state === "request" || state === "finishing";
    el('[data-rec="retry-rhythm"]').disabled = busy || !supported();
    for (const beat of panel.querySelectorAll("[data-beat]")) beat.disabled = busy;
    el('[data-rec="previous"]').hidden = !previousClip;
    for (const key of ["reference", "mine", "both", "previous"]) {
      const b = el(`[data-rec="${key}"]`);
      b.disabled =
        busy ||
        (key === "previous" ? !previousClip : key !== "reference" && !clip);
      b.textContent = listening === key ? "停止播放" : b.dataset.idle;
    }
  }
  function stopTracks() {
    clearInterval(timer);
    stream?.getTracks().forEach((track) => track.stop());
    stream = null;
  }
  function stopListening() {
    playback++;
    excerpt?.stop();
    stopAudio();
    endPersonal?.();
    endPersonal = null;
    listening = "";
  }
  function clearFeedback() {
    excerpt?.destroy();
    excerpt = null;
    // Keep the shared whole-sentence retry button when replacing its result.
    el("[data-rhythm]").append(el('[data-rec="retry-rhythm"]'));
    el("[data-feedback]").replaceChildren();
  }
  function release() {
    launch++;
    stopListening();
    if (recorder && recorder.state !== "inactive") {
      try {
        recorder.stop();
      } catch {
        /* Device already ended. */
      }
    }
    stopTracks();
    recorder = null;
    analysisRound++;
    clearFeedback();
    timing?.close();
    timing = null;
    result = previousResult = null;
    if (clip) URL.revokeObjectURL(clip);
    if (previousClip) URL.revokeObjectURL(previousClip);
    clip = previousClip = "";
    el("[data-rhythm]").hidden = true;
    target = null;
    state = "idle";
    partCapture = null;
  }
  function close(fromUser = false) {
    if (!target) return;
    const follow = fromUser === true && clip && target.afterRecording;
    release();
    if (panel.open) panel.close();
    if (trigger?.isConnected) trigger.focus({ preventScroll: true });
    trigger = null;
    if (follow) onRecordedClose?.(follow);
  }
  function init() {
    panel = document.createElement("dialog");
    panel.className = "record-panel";
    panel.setAttribute("aria-labelledby", "record-heading");
    panel.innerHTML = `<div class="record-header"><h2 id="record-heading">跟读录音对照</h2><button type="button" class="tool" data-rec="close">关闭</button></div>
      <div class="reference-line"><strong lang="ja" data-record-jp></strong><p class="reading" lang="ja" data-record-kana></p><p data-record-zh></p></div>
      <p data-record-tip></p>
      <div class="actions record-start" data-capture-tools><button class="btn primary" data-rec="capture">开始录音</button><button class="tool" data-rec="reference" data-idle="听示范">听示范</button><span class="record-time" aria-hidden="true" data-record-time></span><button class="tool" type="button" data-rec="blind-reveal" hidden>我已自己读过，显示示范</button></div>
      <p class="record-status" role="status" data-record-status></p>
      <section class="rhythm-feedback" aria-label="跟读节奏反馈" data-rhythm hidden><div data-feedback aria-live="polite"></div><button class="tool rhythm-retry" type="button" data-rec="retry-rhythm" hidden>再读整句</button></section>
      <div class="actions take-controls" hidden><button class="tool" data-rec="both" data-idle="连听示范和整句">连听示范和整句</button><button class="tool" data-rec="mine" data-idle="听这遍整句">听这遍整句</button><button class="tool" data-rec="previous" data-idle="听上一遍整句" hidden>听上一遍整句</button></div>
      <details class="review-fold" data-review-fold hidden><summary>把一拍加入明天的复习</summary><div class="beat-bookmark" data-review-beats hidden><label>复习哪一拍 <select data-review-select></select></label><button type="button" class="tool" data-rec="save-beat">明天再练这拍</button><span role="status" data-review-saved></span></div></details>
      <p class="record-note">每遍最多 15 秒。录音在本机处理，整句和每个片段各留最近两遍，关闭后清除。</p>`;
    document.body.append(panel);
    el("[data-review-select]").onchange = () => {
      el("[data-review-saved]").textContent = "";
      reviewPicker();
    };
    panel.addEventListener("cancel", (e) => {
      e.preventDefault();
      close(true);
    });
    panel.addEventListener("close", () => {
      if (!panel.open && target) release();
    });
    panel.addEventListener("click", (e) => {
      const beat = e.target.closest("[data-beat]");
      if (beat && state === "idle" && excerpt) {
        const details = beat.closest("details");
        if (details) details.open = false;
        excerpt.select(Number(beat.dataset.beat), true, Boolean(details));
        return;
      }
      const key = e.target.closest("[data-rec]")?.dataset.rec;
      if (key === "blind-reveal" && state === "idle") {
        target.blind = "";
        reviewPicker();
        controls();
        sayStatus("可以听示范，或录下自己再对照。");
        el('[data-rec="reference"]').focus({ preventScroll: true });
      } else if (key === "save-beat") void saveBeat();
      else if (key === "close") close(true);
      else if (key === "capture-part") {
        if (state === "recording" && partCapture) finishCapture();
        else if (state === "idle" && excerpt?.selection())
          void capture(excerpt.selection());
      } else if (key === "capture") {
        if (state === "recording" && !partCapture) finishCapture();
        else if (state === "idle") void capture();
      } else if (key === "retry-rhythm" && state === "idle")
        void capture(null, excerpt?.selection()?.index);
      else if (["reference", "mine", "both", "previous"].includes(key))
        void play(key);
    });
  }
  function open(button) {
    if (!panel) init();
    if (typeof panel.showModal !== "function") {
      notify("当前浏览器不支持录音面板，可以继续使用课程示范。");
      return;
    }
    close();
    silence();
    trigger = button;
    target = { ...button.dataset };
    reviewChoices = [];
    el("[data-review-fold]").open = false;
    el("[data-review-saved]").textContent = "";
    void loadReviewChoices(target);
    timing = createTimingSession(target);
    excerptPreferences = {
      context: true,
      rate: slow() ? 0.75 : 1,
      loop: false,
    };
    el("[data-rhythm]").hidden = true;
    el('[data-rec="retry-rhythm"]').hidden = true;
    el("[data-record-jp]").textContent = target.reference;
    el("[data-record-kana]").textContent =
      target.reading !== target.reference ? target.reading : "";
    el("[data-record-zh]").textContent = target.zh;
    el("[data-record-tip]").textContent =
      target.tip ||
      "先听示范，再把这句话完整读一遍。回听时，留意每个音占了几拍，以及句尾在哪里停下。";
    el("[data-record-time]").textContent = "";
    sayStatus(
      supported()
        ? ""
        : "当前环境无法使用麦克风。可继续听示范，或在支持录音的浏览器中打开本页。",
    );
    controls();
    panel.showModal();
    panel.scrollTop = 0;
  }
  async function analyze(blob, slowMode) {
    const round = ++analysisRound;
    clearFeedback();
    el("[data-rhythm]").hidden = false;
    const feedback = el("[data-feedback]");
    const retry = el('[data-rec="retry-rhythm"]');
    feedback.textContent = "正在本机比对示范和这遍的节奏…";
    feedback.setAttribute("aria-busy", "true");
    retry.hidden = true;
    const measured = await timing.analyze(blob, slowMode);
    if (round !== analysisRound || !target) return;
    result = measured;
    const view = renderFeedback(feedback, result, previousResult);
    if (view && timing.samples) {
      excerpt = createExcerptPlayer(
        view.excerpt,
        result.units,
        timing.samples,
        excerptPreferences,
        () => {
          stopListening();
          controls();
          sayStatus("");
        },
        retry,
        (index) => {
          view.selectBeat(index);
          syncBeat(result.units[index].first);
        },
      );
      const practiced =
        target.focusFirst !== "" && target.focusFirst !== undefined
          ? result.units.findIndex(
              (u) => u.first === Number(target.focusFirst) && u.reliable,
            )
          : -1;
      const focus =
        practiced >= 0 ? practiced : (result.target ?? previousResult?.target);
      if (Number.isInteger(focus) && result.units[focus]?.reliable)
        excerpt.select(focus);
    }
    feedback.setAttribute("aria-busy", "false");
    retry.hidden = false;
    retry.textContent = excerpt?.selection()
      ? "回到整句重读"
      : result.units?.[result.target]
        ? "按提示重读"
        : "再读一遍";
    controls();
    if (panel.open && state === "idle" && !listening) {
      const first = feedback.querySelector(".beat-choices [aria-pressed=true]") || feedback.querySelector("h3");
      if (!first.matches("button")) first.tabIndex = -1;
      first.focus({ preventScroll: true });
      first.scrollIntoView({ block: "nearest", behavior: "instant" });
    }
  }
  async function finishPart(blob, part, ticket) {
    state = "analyzing-part";
    controls();
    const attempt = await timing.analyzePart(blob, part);
    if (ticket !== launch || !target) return;
    state = "idle";
    if (!attempt) {
      captureError("未能读取这遍片段，可以再次录制。");
      return;
    }
    partCapture = null;
    controls();
    excerpt.addAttempt(part, attempt);
  }
  function showTime(text) {
    el("[data-record-time]").textContent = partCapture ? "" : text;
    const partTime = el("[data-part-time]");
    if (partTime) partTime.textContent = partCapture ? text : "";
  }
  function captureError(message) {
    showTime("");
    if (partCapture && excerpt) excerpt.recordError(message);
    else sayStatus(message);
    partCapture = null;
    state = "idle";
    controls();
  }
  function finishCapture() {
    if (state !== "recording") return;
    state = "finishing";
    controls();
    try {
      if (recorder.state !== "inactive") recorder.stop();
    } catch {
      launch++;
      recorder = null;
      captureError("设备已停止录音。可以再录一次。");
    } finally {
      stopTracks();
    }
  }
  function errorMessage(err) {
    if (err.name === "NotAllowedError" || err.name === "SecurityError")
      return "麦克风权限未开启。你可以继续听示范，或在浏览器的网站设置中允许麦克风后重试。";
    if (err.name === "NotFoundError")
      return "没有找到麦克风。接入设备后可以重试。";
    if (err.name === "NotReadableError")
      return "暂时无法读取麦克风，请检查设备或关闭占用麦克风的应用后重试。";
    return "这次录音未成功，请检查麦克风再试。";
  }
  async function capture(part = null, practicedIndex) {
    partCapture = part;
    stopListening();
    const ticket = ++launch;
    const slowMode = slow();
    state = "request";
    controls();
    if (!part && clip)
      el('[data-rec="capture"]').scrollIntoView({ block: "nearest", behavior: "instant" });
    sayStatus(part ? "" : "请在浏览器提示中选择麦克风权限。");
    try {
      // Speech-call processing can shorten sustained vowels in the timing analysis.
      const media = await navigator.mediaDevices.getUserMedia({
        audio: {
          echoCancellation: false,
          noiseSuppression: false,
          autoGainControl: false,
        },
      });
      if (ticket !== launch) {
        media.getTracks().forEach((track) => track.stop());
        return;
      }
      stream = media;
      const type = [
        "audio/webm;codecs=opus",
        "audio/mp4",
        "audio/ogg;codecs=opus",
      ].find((t) => MediaRecorder.isTypeSupported?.(t));
      const rec = new MediaRecorder(
        stream,
        type ? { mimeType: type } : undefined,
      );
      recorder = rec;
      const chunks = [];
      rec.ondataavailable = (e) => {
        if (ticket === launch && e.data.size) chunks.push(e.data);
      };
      rec.onerror = () => {
        if (ticket !== launch) return;
        launch++;
        stopTracks();
        recorder = null;
        captureError("录音中断。请检查设备后重试。");
      };
      rec.onstop = () => {
        if (ticket !== launch) return;
        stopTracks();
        recorder = null;
        state = "idle";
        showTime("");
        if (chunks.length) {
          const blob = new Blob(chunks, {
            type: rec.mimeType || chunks[0].type,
          });
          if (part) {
            void finishPart(blob, part, ticket);
            return;
          }
          if (previousClip) URL.revokeObjectURL(previousClip);
          previousClip = clip;
          previousResult = result?.units?.[practicedIndex]?.reliable
            ? { ...result, target: practicedIndex }
            : result;
          result = null;
          clip = URL.createObjectURL(blob);
          reviewPicker();
          sayStatus("");
          void analyze(blob, slowMode);
        } else {
          captureError("没有收到录音，请再试一次。");
          return;
        }
        controls();
      };
      stream.getAudioTracks()[0]?.addEventListener(
        "ended",
        () => {
          if (ticket === launch) finishCapture();
        },
        { once: true },
      );
      rec.start();
      state = "recording";
      controls();
      sayStatus(part ? "" : "正在录音，请开口跟读。");
      if (
        part &&
        (document.activeElement === document.body ||
          document.activeElement === panel)
      )
        el('[data-rec="capture-part"]').focus({ preventScroll: true });
      const start = performance.now();
      function tick() {
        const t = Math.floor((performance.now() - start) / 1000);
        showTime(Math.min(t, limit) + " / " + limit + " 秒");
        if (t >= limit) finishCapture();
      }
      tick();
      timer = setInterval(tick, 200);
    } catch (err) {
      if (ticket !== launch) return;
      stopTracks();
      recorder = null;
      captureError(errorMessage(err));
    }
  }
  function personal(url) {
    return new Promise((resolve, reject) => {
      const a = new Audio(url);
      function done(error) {
        a.onended = null;
        a.onerror = null;
        a.pause();
        if (endPersonal === cancel) endPersonal = null;
        if (error) reject(error);
        else resolve();
      }
      const cancel = () => done();
      endPersonal = cancel;
      a.onended = cancel;
      a.onerror = () => done(new Error("这段录音无法回放，请重新录制。"));
      a.play().catch(() => done(new Error("浏览器未能播放录音，请再点一次。")));
    });
  }
  async function play(mode) {
    if (state !== "idle") return;
    const same = listening === mode;
    stopListening();
    if (same) {
      controls();
      sayStatus("播放已停止。");
      return;
    }
    const ticket = playback;
    listening = mode;
    controls();
    try {
      if (mode === "reference" || mode === "both") {
        sayStatus("正在播放示范。");
        await speak(
          target.audio,
          slow(),
          target.reading,
          target.voice === "learner",
        );
      }
      if (ticket !== playback) return;
      if (mode !== "reference") {
        sayStatus("正在回放你的录音。");
        await personal(mode === "previous" ? previousClip : clip);
      }
      if (ticket === playback) sayStatus("播放结束。");
    } catch (err) {
      if (ticket === playback) sayStatus(err.message);
    } finally {
      if (ticket === playback) {
        listening = "";
        controls();
      }
    }
  }
  document.addEventListener("visibilitychange", () => {
    if (document.hidden && target) close();
  });
  window.addEventListener("pagehide", close);
  return { open, close };
}
