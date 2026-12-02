(function () {
  "use strict";

  const STORAGE_KEY = "flashvocab4s_progress_v1";
  const SETTINGS_KEY = "flashvocab4s_settings_v1";

  const ALL_ITEMS = Array.isArray(window.VOCAB_DATA) ? window.VOCAB_DATA : [];

  // App state
  let settings = loadSettings();
  let progressStore = loadProgress();
  let sessionQueue = [];
  let currentCard = null;
  let sessionState = "idle"; // idle | playing | feedback | paused | done
  let comboStreak = 0;

  // Timer state
  let timerRaf = null;
  let timerStart = 0;
  let timerDurationMs = 4000;
  let lastTickSec = null;
  let autoAdvanceTimer = null;

  // Audio context (lazy)
  let audioCtx = null;

  // DOM Elements
  const el = {
    totalWordsBadge: document.getElementById("totalWordsBadge"),
    listCountBadge: document.getElementById("listCountBadge"),
    statMastered: document.getElementById("statMastered"),
    statTotal: document.getElementById("statTotal"),
    statUnseen: document.getElementById("statUnseen"),
    statReview: document.getElementById("statReview"),
    statHard: document.getElementById("statHard"),
    statStreak: document.getElementById("statStreak"),
    overallProgressFill: document.getElementById("overallProgressFill"),
    overallProgressText: document.getElementById("overallProgressText"),

    tabPlay: document.getElementById("tabPlay"),
    tabList: document.getElementById("tabList"),
    viewPlay: document.getElementById("viewPlay"),
    viewList: document.getElementById("viewList"),

    modeSwitch: document.getElementById("modeSwitch"),
    deckFilter: document.getElementById("deckFilter"),
    timeLimitSelect: document.getElementById("timeLimitSelect"),
    chkIncludeStructures: document.getElementById("chkIncludeStructures"),
    chkSound: document.getElementById("chkSound"),
    chkAutoAdvance: document.getElementById("chkAutoAdvance"),

    btnQuickReview: document.getElementById("btnQuickReview"),
    btnQuickHard: document.getElementById("btnQuickHard"),

    stateIdle: document.getElementById("stateIdle"),
    statePlaying: document.getElementById("statePlaying"),
    statePaused: document.getElementById("statePaused"),
    stateDone: document.getElementById("stateDone"),

    btnStart: document.getElementById("btnStart"),
    btnPause: document.getElementById("btnPause"),
    btnResume: document.getElementById("btnResume"),
    btnStop: document.getElementById("btnStop"),
    btnRestartDeck: document.getElementById("btnRestartDeck"),

    cardNum: document.getElementById("cardNum"),
    cardPos: document.getElementById("cardPos"),
    cardRetryBadge: document.getElementById("cardRetryBadge"),
    queueRemainingText: document.getElementById("queueRemainingText"),
    timerFill: document.getElementById("timerFill"),
    timerNum: document.getElementById("timerNum"),

    promptDirection: document.getElementById("promptDirection"),
    promptMain: document.getElementById("promptMain"),
    promptIpa: document.getElementById("promptIpa"),
    btnSpeak: document.getElementById("btnSpeak"),

    answerForm: document.getElementById("answerForm"),
    answerInput: document.getElementById("answerInput"),
    btnSubmit: document.getElementById("btnSubmit"),

    feedbackBox: document.getElementById("feedbackBox"),
    feedbackTitle: document.getElementById("feedbackTitle"),
    feedbackRuleNote: document.getElementById("feedbackRuleNote"),
    fbEn: document.getElementById("fbEn"),
    fbIpa: document.getElementById("fbIpa"),
    fbPos: document.getElementById("fbPos"),
    fbVi: document.getElementById("fbVi"),
    fbSyn: document.getElementById("fbSyn"),
    btnNextCard: document.getElementById("btnNextCard"),
    btnMarkCorrect: document.getElementById("btnMarkCorrect"),

    doneTitle: document.getElementById("doneTitle"),
    doneDesc: document.getElementById("doneDesc"),

    searchInput: document.getElementById("searchInput"),
    listFilter: document.getElementById("listFilter"),
    btnResetProgress: document.getElementById("btnResetProgress"),
    listShowingText: document.getElementById("listShowingText"),
    listModeLabel: document.getElementById("listModeLabel"),
    vocabTableBody: document.getElementById("vocabTableBody"),
  };

  // --- Persistence ---
  function loadSettings() {
    try {
      const raw = localStorage.getItem(SETTINGS_KEY);
      if (raw) {
        return Object.assign(
          { mode: "vi-to-en", timeLimit: 4, includeStructures: true, sound: true, autoAdvance: true, deck: "unfinished" },
          JSON.parse(raw)
        );
      }
    } catch (_) {}
    return { mode: "vi-to-en", timeLimit: 4, includeStructures: true, sound: true, autoAdvance: true, deck: "unfinished" };
  }

  function saveSettings() {
    try {
      localStorage.setItem(SETTINGS_KEY, JSON.stringify(settings));
    } catch (_) {}
  }

  function loadProgress() {
    try {
      const raw = localStorage.getItem(STORAGE_KEY);
      if (raw) {
        const parsed = JSON.parse(raw);
        return {
          "vi-to-en": parsed["vi-to-en"] || {},
          "en-to-vi": parsed["en-to-vi"] || {},
        };
      }
    } catch (_) {}
    return { "vi-to-en": {}, "en-to-vi": {} };
  }

  function saveProgress() {
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(progressStore));
    } catch (_) {}
  }

  function getCardProg(id, mode = settings.mode) {
    const map = progressStore[mode] || (progressStore[mode] = {});
    if (!map[id]) {
      map[id] = { status: "unseen", wrongCount: 0, timeoutCount: 0, passStreak: 0, requiredPasses: 1 };
    }
    return map[id];
  }

  function getActivePool() {
    return settings.includeStructures ? ALL_ITEMS : ALL_ITEMS.filter((it) => it.cat !== "structure");
  }

  // --- Normalization & Matching ---
  function stripDiacritics(str) {
    return str
      .normalize("NFD")
      .replace(/[\u0300-\u036f]/g, "")
      .replace(/đ/g, "d")
      .replace(/Đ/g, "D");
  }

  function cleanCommon(str) {
    return (str || "")
      .toLowerCase()
      .replace(/[’‘`]/g, "'")
      .replace(/[“”]/g, '"')
      .replace(/\s+/g, " ")
      .trim();
  }

  function expandEnVariants(card) {
    const rawList = [card.en, ...(card.altEn || [])];
    const variants = new Set();

    function addForms(s) {
      const c = cleanCommon(s);
      if (!c) return;
      variants.add(c);
      variants.add(c.replace(/-/g, " "));
      variants.add(c.replace(/\(/g, "").replace(/\)/g, "").replace(/\s+/g, " ").trim());
      variants.add(c.replace(/\([^)]*\)/g, "").replace(/\s+/g, " ").trim());
      // st / sb expansions
      variants.add(c.replace(/\bst\b/g, "something").replace(/\bsb\b/g, "somebody"));
      variants.add(c.replace(/\bsomething\b/g, "st").replace(/\bsomebody\b/g, "sb"));
      variants.add(c.replace(/\s+\b(st|sb|something|somebody)\b$/g, "").trim());
    }

    for (const item of rawList) {
      addForms(item);
      if (item.includes("/")) {
        item.split("/").forEach((part) => addForms(part));
      }
      if (item.includes("=")) {
        item.split("=").forEach((part) => addForms(part));
      }
    }

    variants.delete("");
    return Array.from(variants);
  }

  function levenshtein(a, b) {
    if (a === b) return 0;
    const m = a.length;
    const n = b.length;
    if (m === 0) return n;
    if (n === 0) return m;
    const dp = Array.from({ length: n + 1 }, (_, i) => i);
    for (let i = 1; i <= m; i++) {
      let prev = i - 1;
      dp[0] = i;
      for (let j = 1; j <= n; j++) {
        const temp = dp[j];
        if (a[i - 1] === b[j - 1]) {
          dp[j] = prev;
        } else {
          dp[j] = 1 + Math.min(prev, dp[j], dp[j - 1]);
        }
        prev = temp;
      }
    }
    return dp[n];
  }

  function checkAnswer(userRaw, card, mode) {
    const userClean = cleanCommon(userRaw);
    if (!userClean) return false;

    if (mode === "vi-to-en") {
      const variants = expandEnVariants(card);
      const userNoHyphen = userClean.replace(/-/g, " ").replace(/['.]/g, "");
      for (const v of variants) {
        const vNoHyphen = v.replace(/-/g, " ").replace(/['.]/g, "");
        if (userClean === v || userNoHyphen === vNoHyphen) return true;
        // Minor typo tolerance for longer words (>= 6 chars)
        if (vNoHyphen.length >= 6 && Math.abs(userNoHyphen.length - vNoHyphen.length) <= 1) {
          if (levenshtein(userNoHyphen, vNoHyphen) <= 1) return true;
        }
      }
      return false;
    }

    // en-to-vi: accent-insensitive + multi-meaning support
    const userNoAccent = stripDiacritics(userClean).replace(/[.,;!?()]/g, " ").replace(/\s+/g, " ").trim();
    if (userNoAccent.length < 2) return false;

    const fullVi = stripDiacritics(cleanCommon(card.vi));
    const fullViNoParen = fullVi.replace(/\([^)]*\)/g, "").replace(/\s+/g, " ").trim();

    if (userNoAccent === fullViNoParen || userNoAccent === fullVi.replace(/[()]/g, "")) {
      return true;
    }

    const segments = fullViNoParen
      .split(/[;,/]/)
      .map((s) => s.trim())
      .filter((s) => s.length >= 2);

    for (const seg of segments) {
      if (userNoAccent === seg) return true;
      // Allow slight typo on longer Vietnamese meanings
      if (seg.length >= 6 && levenshtein(userNoAccent, seg) <= 1) return true;
      // If a segment is a long descriptive sentence (>= 5 words), accept strong keyword overlap
      const segWords = seg.split(" ").filter((w) => w.length >= 2);
      const userWords = userNoAccent.split(" ").filter((w) => w.length >= 2);
      if (segWords.length >= 5 && userWords.length >= 3) {
        const hits = userWords.filter((uw) => segWords.includes(uw)).length;
        if (hits >= Math.min(3, Math.ceil(segWords.length * 0.45)) && hits / userWords.length >= 0.65) {
          return true;
        }
      }
    }

    return false;
  }

  // --- Audio & Speech ---
  function playTone(type) {
    if (!settings.sound) return;
    try {
      if (!audioCtx) audioCtx = new (window.AudioContext || window.webkitAudioContext)();
      if (audioCtx.state === "suspended") audioCtx.resume();
      const now = audioCtx.currentTime;
      const osc = audioCtx.createOscillator();
      const gain = audioCtx.createGain();
      osc.connect(gain);
      gain.connect(audioCtx.destination);

      if (type === "ok") {
        osc.type = "sine";
        osc.frequency.setValueAtTime(660, now);
        osc.frequency.exponentialRampToValueAtTime(990, now + 0.09);
        gain.gain.setValueAtTime(0.12, now);
        gain.gain.exponentialRampToValueAtTime(0.001, now + 0.16);
        osc.start(now);
        osc.stop(now + 0.17);
      } else if (type === "fail") {
        osc.type = "triangle";
        osc.frequency.setValueAtTime(240, now);
        osc.frequency.exponentialRampToValueAtTime(140, now + 0.18);
        gain.gain.setValueAtTime(0.14, now);
        gain.gain.exponentialRampToValueAtTime(0.001, now + 0.22);
        osc.start(now);
        osc.stop(now + 0.23);
      } else if (type === "tick") {
        osc.type = "sine";
        osc.frequency.setValueAtTime(880, now);
        gain.gain.setValueAtTime(0.03, now);
        gain.gain.exponentialRampToValueAtTime(0.001, now + 0.04);
        osc.start(now);
        osc.stop(now + 0.05);
      }
    } catch (_) {}
  }

  function speakWord(text) {
    if (!("speechSynthesis" in window)) return;
    try {
      window.speechSynthesis.cancel();
      const cleaned = text
        .replace(/\([^)]*\)/g, "")
        .replace(/\bst\b/gi, "something")
        .replace(/\bsb\b/gi, "somebody")
        .replace(/\//g, " or ")
        .replace(/=/g, ", ");
      const utter = new SpeechSynthesisUtterance(cleaned);
      utter.lang = "en-US";
      utter.rate = 1.05;
      window.speechSynthesis.speak(utter);
    } catch (_) {}
  }

  // --- Stats & UI Sync ---
  function updateStats() {
    const pool = getActivePool();
    const total = pool.length;
    let mastered = 0;
    let unseen = 0;
    let review = 0;
    let hard = 0;

    for (const item of pool) {
      const p = getCardProg(item.id);
      if (p.status === "mastered") mastered++;
      else if (p.status === "unseen") unseen++;
      else {
        review++;
        if (p.wrongCount >= 2 || p.requiredPasses >= 2) hard++;
      }
    }

    el.totalWordsBadge.textContent = String(total);
    el.listCountBadge.textContent = String(total);
    el.statTotal.textContent = String(total);
    el.statMastered.textContent = String(mastered);
    el.statUnseen.textContent = String(unseen);
    el.statReview.textContent = String(review);
    el.statHard.textContent = String(hard);
    el.statStreak.textContent = String(comboStreak);

    const pct = total ? Math.round((mastered / total) * 100) : 0;
    el.overallProgressFill.style.width = `${pct}%`;
    el.overallProgressText.textContent = `${pct}% hoàn thành (${mastered}/${total})`;
  }

  function shuffle(arr) {
    const copy = arr.slice();
    for (let i = copy.length - 1; i > 0; i--) {
      const j = Math.floor(Math.random() * (i + 1));
      [copy[i], copy[j]] = [copy[j], copy[i]];
    }
    return copy;
  }

  function buildQueue() {
    const pool = getActivePool();
    const deck = settings.deck;
    let selected = [];

    if (deck === "unfinished") {
      // Prioritize review/hard words mixed with unseen so all >300 words get finished!
      const reviews = pool.filter((c) => getCardProg(c.id).status === "review");
      const unseens = pool.filter((c) => getCardProg(c.id).status === "unseen");
      selected = [...shuffle(reviews), ...shuffle(unseens)];
    } else if (deck === "review") {
      selected = shuffle(pool.filter((c) => getCardProg(c.id).status === "review"));
    } else if (deck === "hard") {
      selected = shuffle(
        pool.filter((c) => {
          const p = getCardProg(c.id);
          return p.status === "review" && (p.wrongCount >= 2 || p.requiredPasses >= 2);
        })
      );
    } else if (deck === "all") {
      selected = shuffle(pool);
    } else if (deck.startsWith("batch-")) {
      const idx = parseInt(deck.split("-")[1], 10) - 1;
      const start = idx * 50;
      const end = idx === 6 ? pool.length : start + 50;
      const slice = pool.slice(start, end);
      const unfinished = slice.filter((c) => getCardProg(c.id).status !== "mastered");
      selected = unfinished.length ? shuffle(unfinished) : shuffle(slice);
    }

    sessionQueue = selected;
  }

  function showArenaState(name) {
    el.stateIdle.classList.add("hidden");
    el.statePlaying.classList.add("hidden");
    el.statePaused.classList.add("hidden");
    el.stateDone.classList.add("hidden");

    if (name === "idle") el.stateIdle.classList.remove("hidden");
    else if (name === "playing") el.statePlaying.classList.remove("hidden");
    else if (name === "paused") el.statePaused.classList.remove("hidden");
    else if (name === "done") el.stateDone.classList.remove("hidden");
  }

  // --- Game Loop ---
  function startSession() {
    clearTimers();
    buildQueue();
    if (sessionQueue.length === 0) {
      sessionState = "done";
      showArenaState("done");
      const deck = settings.deck;
      if (deck === "review") {
        el.doneTitle.textContent = "Không còn từ quá 4s / sai!";
        el.doneDesc.textContent = "Bạn đã kiểm tra lại xong tất cả các từ trong hàng đợi ôn tập.";
      } else if (deck === "hard") {
        el.doneTitle.textContent = "Đã dọn sạch từ sai nhiều lần!";
        el.doneDesc.textContent = "Tuyệt vời! Hiện không còn từ nào bị sai nhiều lần đang chờ test lại.";
      } else {
        el.doneTitle.textContent = "Chúc mừng! Đã thuộc 100% kho từ!";
        el.doneDesc.textContent = "Bạn đã vượt qua toàn bộ từ vựng trong bộ đề này trong thời gian quy định!";
      }
      return;
    }

    showArenaState("playing");
    nextCard();
  }

  function nextCard() {
    clearTimers();
    if (sessionQueue.length === 0) {
      sessionState = "done";
      showArenaState("done");
      el.doneTitle.textContent = "Hoàn thành phiên luyện tập!";
      el.doneDesc.textContent = "Tất cả từ trong lượt này (bao gồm cả các từ quá 4s và sai nhiều lần) đã được kiểm tra xong!";
      updateStats();
      return;
    }

    currentCard = sessionQueue.shift();
    sessionState = "playing";

    const prog = getCardProg(currentCard.id);
    el.cardNum.textContent = `#${currentCard.num}`;
    el.cardPos.textContent = currentCard.pos || "word";
    el.queueRemainingText.textContent = `Còn trong phiên: ${sessionQueue.length + 1}`;

    if (prog.status === "review") {
      el.cardRetryBadge.classList.remove("hidden");
      if (prog.wrongCount >= 2 || prog.requiredPasses >= 2) {
        el.cardRetryBadge.className = "badge-status is-hard";
        el.cardRetryBadge.textContent = `Sai nhiều lần (${prog.passStreak}/${prog.requiredPasses})`;
      } else {
        el.cardRetryBadge.className = "badge-status is-review";
        el.cardRetryBadge.textContent = "Kiểm tra lại";
      }
    } else {
      el.cardRetryBadge.classList.add("hidden");
    }

    if (settings.mode === "vi-to-en") {
      el.promptDirection.textContent = "NHẬP TỪ TIẾNG ANH";
      el.promptMain.textContent = currentCard.vi;
      el.promptIpa.textContent = "";
      el.btnSpeak.classList.add("hidden");
      el.answerInput.placeholder = "Gõ từ tiếng Anh trong 4s...";
    } else {
      el.promptDirection.textContent = "NHẬP NGHĨA TIẾNG VIỆT";
      el.promptMain.textContent = currentCard.en;
      el.promptIpa.textContent = currentCard.ipa || "";
      el.btnSpeak.classList.remove("hidden");
      el.answerInput.placeholder = "Gõ nghĩa tiếng Việt (có hoặc không dấu)...";
    }

    el.feedbackBox.classList.add("hidden");
    el.answerInput.value = "";
    el.answerInput.disabled = false;
    el.btnSubmit.disabled = false;
    el.answerInput.classList.remove("is-correct", "is-wrong");
    el.answerInput.focus();

    startTimer();
  }

  function clearTimers() {
    if (timerRaf) {
      cancelAnimationFrame(timerRaf);
      timerRaf = null;
    }
    if (autoAdvanceTimer) {
      clearTimeout(autoAdvanceTimer);
      autoAdvanceTimer = null;
    }
    lastTickSec = null;
  }

  function startTimer() {
    const limitSec = Number(settings.timeLimit);
    if (!limitSec || limitSec <= 0) {
      el.timerFill.style.transform = "scaleX(1)";
      el.timerFill.className = "timer-fill";
      el.timerNum.textContent = "∞";
      el.timerNum.className = "timer-num";
      return;
    }

    timerDurationMs = limitSec * 1000;
    timerStart = performance.now();
    lastTickSec = limitSec;

    function step(now) {
      if (sessionState !== "playing") return;
      const elapsed = now - timerStart;
      const remainMs = Math.max(0, timerDurationMs - elapsed);
      const ratio = remainMs / timerDurationMs;

      el.timerFill.style.transform = `scaleX(${ratio})`;
      el.timerNum.textContent = `${(remainMs / 1000).toFixed(1)}s`;

      if (remainMs <= 1500) {
        el.timerFill.className = "timer-fill danger";
        el.timerNum.className = "timer-num danger";
        const secCeil = Math.ceil(remainMs / 1000);
        if (secCeil !== lastTickSec && remainMs > 0) {
          lastTickSec = secCeil;
          playTone("tick");
        }
      } else if (remainMs <= 2500) {
        el.timerFill.className = "timer-fill warn";
        el.timerNum.className = "timer-num";
      } else {
        el.timerFill.className = "timer-fill";
        el.timerNum.className = "timer-num";
      }

      if (remainMs <= 0) {
        handleResult(false, true);
        return;
      }
      timerRaf = requestAnimationFrame(step);
    }

    timerRaf = requestAnimationFrame(step);
  }

  function requeueCard(card, delayMin, delayMax) {
    // Avoid duplicating if already sitting near front
    const pos = Math.min(sessionQueue.length, delayMin + Math.floor(Math.random() * (delayMax - delayMin + 1)));
    sessionQueue.splice(pos, 0, card);
  }

  function handleResult(isCorrect, isTimeout) {
    if (sessionState !== "playing" || !currentCard) return;
    clearTimers();
    sessionState = "feedback";

    el.answerInput.disabled = true;
    el.btnSubmit.disabled = true;

    const prog = getCardProg(currentCard.id);
    let ruleMessage = "";

    if (isCorrect) {
      comboStreak++;
      playTone("ok");
      el.answerInput.classList.add("is-correct");

      if (prog.status === "unseen") {
        prog.status = "mastered";
        prog.passStreak = 1;
        ruleMessage = "✓ Đã thuộc ngay!";
      } else if (prog.status === "review") {
        prog.passStreak += 1;
        if (prog.passStreak >= prog.requiredPasses) {
          prog.status = "mastered";
          ruleMessage = "✓ Vượt qua bài test lại — Đã thuộc!";
        } else {
          // Still needs more passes because it was wrong multiple times
          requeueCard(currentCard, 3, 6);
          ruleMessage = `Đúng ${prog.passStreak}/${prog.requiredPasses} lần — Sẽ test lại tiếp để chắc chắn!`;
        }
      } else {
        ruleMessage = "✓ Chính xác!";
      }

      el.feedbackBox.className = "feedback-box ok";
      el.feedbackTitle.textContent = "🎉 Chính xác!";
      el.btnMarkCorrect.classList.add("hidden");
    } else {
      comboStreak = 0;
      playTone("fail");
      el.answerInput.classList.add("is-wrong");

      prog.status = "review";
      prog.passStreak = 0;

      if (isTimeout) {
        prog.timeoutCount += 1;
      } else {
        prog.wrongCount += 1;
      }

      const totalMisses = prog.wrongCount + prog.timeoutCount;
      if (prog.wrongCount >= 2 || totalMisses >= 2) {
        prog.requiredPasses = Math.min(3, Math.max(2, prog.wrongCount));
        ruleMessage = `Sai/Quá giờ ${totalMisses} lần — Phải trả lời đúng ${prog.requiredPasses} lần mới qua!`;
      } else {
        prog.requiredPasses = Math.max(prog.requiredPasses, 1);
        ruleMessage = isTimeout
          ? "Hết 4 giây — Đã lưu để kiểm tra lại sau!"
          : "Sai 1 lần — Đã lưu để kiểm tra lại sau!";
      }

      // Re-insert into queue shortly so user practices and finishes >300 words properly
      requeueCard(currentCard, 3, 5);

      el.feedbackBox.className = isTimeout ? "feedback-box timeout" : "feedback-box fail";
      el.feedbackTitle.textContent = isTimeout ? "⏱️ Hết 4 giây!" : "❌ Chưa chính xác!";
      el.btnMarkCorrect.classList.toggle("hidden", isTimeout);
    }

    saveProgress();
    updateStats();

    el.feedbackRuleNote.textContent = ruleMessage;
    el.fbEn.textContent = currentCard.en;
    el.fbIpa.textContent = currentCard.ipa || "";
    el.fbPos.textContent = currentCard.pos || "";
    el.fbVi.textContent = `Nghĩa: ${currentCard.vi}`;
    el.fbSyn.textContent = currentCard.synAnt || "";
    el.feedbackBox.classList.remove("hidden");

    if (settings.autoAdvance) {
      const delay = isCorrect ? 750 : 2100;
      autoAdvanceTimer = setTimeout(() => {
        if (sessionState === "feedback") nextCard();
      }, delay);
    } else {
      el.btnNextCard.focus();
    }
  }

  function markManualCorrect() {
    if (sessionState !== "feedback" || !currentCard) return;
    clearTimers();
    const prog = getCardProg(currentCard.id);
    // Undo the fail recorded just now
    if (prog.wrongCount > 0) prog.wrongCount -= 1;
    // Remove duplicate requeued instance if present
    const idx = sessionQueue.indexOf(currentCard);
    if (idx !== -1) sessionQueue.splice(idx, 1);

    if (prog.wrongCount === 0 && prog.timeoutCount === 0) {
      prog.status = "mastered";
      prog.passStreak = 1;
    } else {
      prog.passStreak += 1;
      if (prog.passStreak >= prog.requiredPasses) {
        prog.status = "mastered";
      }
    }
    comboStreak++;
    saveProgress();
    updateStats();
    nextCard();
  }

  function pauseSession() {
    if (sessionState !== "playing" && sessionState !== "feedback") return;
    clearTimers();
    if (currentCard) sessionQueue.unshift(currentCard);
    currentCard = null;
    sessionState = "paused";
    showArenaState("paused");
  }

  function resumeSession() {
    if (sessionState !== "paused") return;
    showArenaState("playing");
    nextCard();
  }

  function stopSession() {
    clearTimers();
    currentCard = null;
    sessionQueue = [];
    sessionState = "idle";
    showArenaState("idle");
  }

  // --- List View ---
  function renderList() {
    const pool = getActivePool();
    const q = stripDiacritics(cleanCommon(el.searchInput.value));
    const filter = el.listFilter.value;

    el.listModeLabel.textContent = settings.mode === "vi-to-en" ? "Việt → Anh" : "Anh → Việt";

    const filtered = pool.filter((item) => {
      const p = getCardProg(item.id);
      if (filter === "review" && p.status !== "review") return false;
      if (filter === "hard" && !(p.status === "review" && (p.wrongCount >= 2 || p.requiredPasses >= 2))) return false;
      if (filter === "unseen" && p.status !== "unseen") return false;
      if (filter === "mastered" && p.status !== "mastered") return false;

      if (q) {
        const hay = stripDiacritics(cleanCommon(`${item.num} ${item.en} ${item.vi} ${item.synAnt || ""}`));
        return hay.includes(q);
      }
      return true;
    });

    el.listShowingText.textContent = `Hiển thị ${filtered.length} / ${pool.length} từ`;

    const rowsHtml = filtered
      .map((item) => {
        const p = getCardProg(item.id);
        let statusLabel = "Chưa học";
        let statusCls = "unseen";
        if (p.status === "mastered") {
          statusLabel = "Đã thuộc";
          statusCls = "mastered";
        } else if (p.status === "review") {
          if (p.wrongCount >= 2 || p.requiredPasses >= 2) {
            statusLabel = `Sai nhiều (${p.passStreak}/${p.requiredPasses})`;
            statusCls = "hard";
          } else {
            statusLabel = "Cần kiểm tra lại";
            statusCls = "review";
          }
        }

        const safeEn = escapeHtml(item.en);
        const safeIpa = escapeHtml(item.ipa || "");
        const safePos = escapeHtml(item.pos || "");
        const safeVi = escapeHtml(item.vi);
        const safeSyn = item.synAnt ? `<div class="muted" style="font-size:0.78rem">${escapeHtml(item.synAnt)}</div>` : "";

        return `
          <tr>
            <td><strong>#${item.num}</strong></td>
            <td>
              <strong>${safeEn}</strong>
              <button type="button" class="mini-speak" data-speak="${safeEn}" title="Nghe phát âm">🔊</button>
              ${safeIpa ? `<div class="ipa-text" style="font-size:0.82rem">${safeIpa}</div>` : ""}
            </td>
            <td><span class="badge-pos">${safePos}</span></td>
            <td>${safeVi}${safeSyn}</td>
            <td><span class="status-pill ${statusCls}">${statusLabel}</span></td>
            <td>Sai: ${p.wrongCount} • Quá 4s: ${p.timeoutCount}</td>
          </tr>
        `;
      })
      .join("");

    el.vocabTableBody.innerHTML = rowsHtml || `<tr><td colspan="6" style="text-align:center;color:var(--muted);padding:24px">Không tìm thấy từ phù hợp.</td></tr>`;
  }

  function escapeHtml(str) {
    return str
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;");
  }

  // --- Event Listeners ---
  function syncSettingsUI() {
    el.modeSwitch.querySelectorAll(".seg-btn").forEach((btn) => {
      btn.classList.toggle("active", btn.dataset.mode === settings.mode);
    });
    el.deckFilter.value = settings.deck;
    el.timeLimitSelect.value = String(settings.timeLimit);
    el.chkIncludeStructures.checked = Boolean(settings.includeStructures);
    el.chkSound.checked = Boolean(settings.sound);
    el.chkAutoAdvance.checked = Boolean(settings.autoAdvance);
  }

  el.tabPlay.addEventListener("click", () => {
    el.tabPlay.classList.add("active");
    el.tabList.classList.remove("active");
    el.viewPlay.classList.remove("hidden");
    el.viewList.classList.add("hidden");
  });

  el.tabList.addEventListener("click", () => {
    if (sessionState === "playing" || sessionState === "feedback") pauseSession();
    el.tabList.classList.add("active");
    el.tabPlay.classList.remove("active");
    el.viewList.classList.remove("hidden");
    el.viewPlay.classList.add("hidden");
    renderList();
  });

  el.modeSwitch.addEventListener("click", (e) => {
    const btn = e.target.closest(".seg-btn");
    if (!btn) return;
    settings.mode = btn.dataset.mode;
    saveSettings();
    syncSettingsUI();
    comboStreak = 0;
    updateStats();
    if (sessionState !== "idle") stopSession();
  });

  el.deckFilter.addEventListener("change", () => {
    settings.deck = el.deckFilter.value;
    saveSettings();
    if (sessionState !== "idle") stopSession();
  });

  el.timeLimitSelect.addEventListener("change", () => {
    settings.timeLimit = Number(el.timeLimitSelect.value);
    saveSettings();
  });

  el.chkIncludeStructures.addEventListener("change", () => {
    settings.includeStructures = el.chkIncludeStructures.checked;
    saveSettings();
    updateStats();
    if (sessionState !== "idle") stopSession();
  });

  el.chkSound.addEventListener("change", () => {
    settings.sound = el.chkSound.checked;
    saveSettings();
  });

  el.chkAutoAdvance.addEventListener("change", () => {
    settings.autoAdvance = el.chkAutoAdvance.checked;
    saveSettings();
  });

  el.btnQuickReview.addEventListener("click", () => {
    settings.deck = "review";
    saveSettings();
    syncSettingsUI();
    el.tabPlay.click();
    startSession();
  });

  el.btnQuickHard.addEventListener("click", () => {
    settings.deck = "hard";
    saveSettings();
    syncSettingsUI();
    el.tabPlay.click();
    startSession();
  });

  el.btnStart.addEventListener("click", startSession);
  el.btnRestartDeck.addEventListener("click", startSession);
  el.btnPause.addEventListener("click", pauseSession);
  el.btnResume.addEventListener("click", resumeSession);
  el.btnStop.addEventListener("click", stopSession);
  el.btnNextCard.addEventListener("click", nextCard);
  el.btnMarkCorrect.addEventListener("click", markManualCorrect);

  el.btnSpeak.addEventListener("click", () => {
    if (currentCard) speakWord(currentCard.en);
    el.answerInput.focus();
  });

  el.answerForm.addEventListener("submit", (e) => {
    e.preventDefault();
    if (sessionState !== "playing" || !currentCard) return;
    const isOk = checkAnswer(el.answerInput.value, currentCard, settings.mode);
    handleResult(isOk, false);
  });

  el.searchInput.addEventListener("input", renderList);
  el.listFilter.addEventListener("change", renderList);

  el.vocabTableBody.addEventListener("click", (e) => {
    const btn = e.target.closest(".mini-speak");
    if (btn) speakWord(btn.dataset.speak);
  });

  el.btnResetProgress.addEventListener("click", () => {
    const modeName = settings.mode === "vi-to-en" ? "Việt → Anh" : "Anh → Việt";
    if (!confirm(`Bạn có chắc muốn xóa toàn bộ tiến độ của chế độ "${modeName}" để học lại từ đầu không?`)) {
      return;
    }
    progressStore[settings.mode] = {};
    comboStreak = 0;
    saveProgress();
    updateStats();
    renderList();
  });

  document.addEventListener("keydown", (e) => {
    if (el.viewPlay.classList.contains("hidden")) return;

    if (e.key === "Escape") {
      if (sessionState === "playing" || sessionState === "feedback") pauseSession();
      else if (sessionState === "paused") resumeSession();
    } else if (e.key === "Tab" && sessionState === "playing" && currentCard) {
      e.preventDefault();
      if (settings.mode === "en-to-vi") speakWord(currentCard.en);
    } else if (e.key === "Enter") {
      if (sessionState === "idle") {
        e.preventDefault();
        startSession();
      } else if (sessionState === "paused") {
        e.preventDefault();
        resumeSession();
      } else if (sessionState === "feedback") {
        e.preventDefault();
        nextCard();
      } else if (sessionState === "done") {
        e.preventDefault();
        startSession();
      }
    }
  });

  // Init
  syncSettingsUI();
  updateStats();
})();
