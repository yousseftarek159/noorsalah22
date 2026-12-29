/* Noor — browser-first implementation. API data is loaded live; personal progress is stored locally and optionally synced with Firebase. */
(() => {
  'use strict';

  const $ = (selector, root = document) => root.querySelector(selector);
  const $$ = (selector, root = document) => Array.from(root.querySelectorAll(selector));
  const STORAGE_KEY = 'noor.app.v1';
  const prayerItems = [
    { key: 'Fajr', name: 'الفجر', icon: '☼' },
    { key: 'Sunrise', name: 'الشروق', icon: '⌁', informational: true },
    { key: 'Dhuhr', name: 'الظهر', icon: '☀' },
    { key: 'Asr', name: 'العصر', icon: '◒' },
    { key: 'Maghrib', name: 'المغرب', icon: '◔' },
    { key: 'Isha', name: 'العشاء', icon: '☾' }
  ];
  const trackablePrayers = prayerItems.filter(item => !item.informational);
  const arNums = value => Number(value || 0).toLocaleString('ar-EG');
  const dateKey = (date = new Date()) => `${date.getFullYear()}-${String(date.getMonth()+1).padStart(2,'0')}-${String(date.getDate()).padStart(2,'0')}`;
  const apiDate = (date = new Date()) => `${String(date.getDate()).padStart(2,'0')}-${String(date.getMonth()+1).padStart(2,'0')}-${date.getFullYear()}`;
  const safeText = value => String(value ?? '').replace(/[&<>"']/g, ch => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[ch]));
  const defaultState = () => ({
    displayName: 'زائر نور', theme: 'light', method: 5,
    location: { kind: 'coords', lat: 30.0131, lon: 31.2089, label: 'القاهرة الكبرى، مصر' },
    prayers: {}, tasbeeh: { count: 0, dhikr: 'سبحان الله', goal: 33, sound: true },
    adhkarProgress: {}, favorites: [], bookmarks: [], lastPage: 1, notificationEnabled: false
  });
  let state = loadState();
  let prayerToday = null;
  let prayerTomorrow = null;
  let countdownInterval = null;
  let audioEl = null;
  let surahList = [];
  let quranPages = null;
  let currentPage = Math.min(604, Math.max(1, Number(state.lastPage || 1)));
  let selectedAdhkarCategory = 'morning';
  let firebaseReady = false;
  let auth = null;
  let firestore = null;
  let currentFirebaseUser = null;
  let cloudSaveTimer = null;
  let toastTimer = null;
  let prayerNoticeKey = '';
  let currentAudioSurah = 1;
  let lastLoadedDateKey = dateKey();

  function loadState() {
    try {
      const saved = JSON.parse(localStorage.getItem(STORAGE_KEY) || 'null');
      return saved ? { ...defaultState(), ...saved, location: { ...defaultState().location, ...(saved.location || {}) }, tasbeeh: { ...defaultState().tasbeeh, ...(saved.tasbeeh || {}) } } : defaultState();
    } catch (error) { return defaultState(); }
  }

  function showToast(message) {
    const toast = $('#toast');
    if (!toast) return;
    toast.textContent = message;
    toast.classList.add('show');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => toast.classList.remove('show'), 2600);
  }

  function saveState(sync = true) {
    try { localStorage.setItem(STORAGE_KEY, JSON.stringify(state)); }
    catch (error) { showToast('تعذّر حفظ البيانات على هذا الجهاز.'); }
    updateHeaderProfile();
    updateTasbeehUI();
    renderPrayerTracker();
    if (sync && currentFirebaseUser && firestore) scheduleCloudSave();
  }

  function scheduleCloudSave() {
    clearTimeout(cloudSaveTimer);
    cloudSaveTimer = setTimeout(async () => {
      if (!currentFirebaseUser || !firestore) return;
      try {
        await firestore.collection('users').doc(currentFirebaseUser.uid).set({ appData: state, updatedAt: firebase.firestore.FieldValue.serverTimestamp() }, { merge: true });
      } catch (error) {
        console.warn('Cloud sync failed:', error);
        showToast('تعذرت المزامنة السحابية؛ بياناتك ما زالت محفوظة على الجهاز.');
      }
    }, 900);
  }

  function updateHeaderProfile() {
    const name = state.displayName || 'زائر نور';
    $('#header-name').textContent = name;
    $('#header-avatar').textContent = [...name.trim()][0] || 'ن';
    $('#display-name').value = $('#display-name').value || name;
  }

  function setTheme(theme) {
    state.theme = theme === 'dark' ? 'dark' : 'light';
    document.body.classList.toggle('dark-theme', state.theme === 'dark');
    $('#dark-mode-switch').checked = state.theme === 'dark';
    $('#theme-toggle').textContent = state.theme === 'dark' ? '☀' : '☾';
    saveState();
  }

  function showPage(page) {
    const valid = ['home','prayers','mushaf','tasbeeh','adhkar','tracker','settings'];
    if (!valid.includes(page)) page = 'home';
    $$('.page-section').forEach(section => section.classList.toggle('active', section.id === `page-${page}`));
    $$('[data-page]').forEach(button => button.classList.toggle('active', button.dataset.page === page));
    const titles = {home:'لوحة اليوم',prayers:'مواقيت الصلاة',mushaf:'المصحف الشريف',tasbeeh:'السبحة الإلكترونية',adhkar:'الأذكار',tracker:'متابعة الصلوات',settings:'الحساب والإعدادات'};
    $('#page-heading').textContent = titles[page];
    window.scrollTo({ top: 0, behavior: 'smooth' });
    if (page === 'mushaf') loadQuran();
    if (page === 'prayers' && !prayerToday) loadPrayerTimes();
    if (page === 'tracker') renderPrayerTracker();
    if (page === 'adhkar') renderAdhkar();
  }

  function todayPrayerRecord() {
    const key = dateKey();
    if (!state.prayers[key]) state.prayers[key] = {};
    return state.prayers[key];
  }

  function prayerProgress() {
    const record = todayPrayerRecord();
    const count = trackablePrayers.filter(item => !!record[item.key]).length;
    return { count, percent: Math.round(count / 5 * 100), record };
  }

  function renderPrayerTracker() {
    const { count, percent, record } = prayerProgress();
    const ring1 = $('#home-progress-ring');
    const ring2 = $('#tracker-progress-ring');
    if (ring1) ring1.style.setProperty('--progress', `${percent}%`);
    if (ring2) ring2.style.setProperty('--progress', `${percent}%`);
    if ($('#home-prayer-count')) $('#home-prayer-count').textContent = `${arNums(count)}/٥`;
    if ($('#tracker-main-count')) $('#tracker-main-count').textContent = `${arNums(count)} / ٥`;
    if ($('#home-progress-label')) $('#home-progress-label').textContent = count === 5 ? 'أحسنت، اكتمل يومك' : count === 0 ? 'بداية طيبة' : 'استمر بخطوات هادئة';
    if ($('#home-progress-text')) $('#home-progress-text').textContent = count === 5 ? 'نسأل الله القبول والثبات.' : `أتممت ${arNums(count)} من الصلوات الخمس اليوم.`;
    if ($('#tracker-encouragement')) $('#tracker-encouragement').textContent = count === 5 ? 'ما شاء الله، اكتمل تسجيل اليوم' : count === 0 ? 'كل صلاة نور' : 'بارك الله في سعيك';
    if ($('#tracker-encouragement-text')) $('#tracker-encouragement-text').textContent = count === 5 ? 'نسأل الله القبول.' : 'سجّل الصلاة بعد أدائها، دون ضغط أو استعجال.';
    if ($('#tracker-date-title')) $('#tracker-date-title').textContent = new Intl.DateTimeFormat('ar-EG',{weekday:'long',day:'numeric',month:'long'}).format(new Date());
    if ($('#tracker-date-badge')) $('#tracker-date-badge').textContent = new Intl.DateTimeFormat('ar-EG',{day:'numeric',month:'long'}).format(new Date());
    if ($('#tracker-prayer-list')) {
      $('#tracker-prayer-list').innerHTML = trackablePrayers.map(item => `
        <article class="tracker-prayer-card ${record[item.key] ? 'done' : ''}">
          <span class="tracker-prayer-icon">${item.icon}</span><b>${item.name}</b>
          <small>${record[item.key] ? 'تم تسجيلها' : 'لم تُسجّل بعد'}</small>
          <button class="tracker-check" data-toggle-prayer="${item.key}">${record[item.key] ? '✓ تمّت' : 'تسجيل الصلاة'}</button>
        </article>`).join('');
      $$('[data-toggle-prayer]', $('#tracker-prayer-list')).forEach(button => button.addEventListener('click', () => togglePrayer(button.dataset.togglePrayer)));
    }
    renderHistoryBars();
  }

  function togglePrayer(key) {
    const record = todayPrayerRecord();
    record[key] = !record[key];
    saveState();
    renderPrayerTracker();
    renderHomePrayerStrip();
    showToast(record[key] ? 'تم تسجيل الصلاة.' : 'تم تحديث سجل الصلاة.');
  }

  function renderHistoryBars() {
    const el = $('#week-bars');
    if (!el) return;
    const today = new Date();
    const days = [];
    let total = 0;
    for (let offset = 6; offset >= 0; offset--) {
      const d = new Date(today); d.setDate(today.getDate() - offset);
      const count = trackablePrayers.filter(item => state.prayers[dateKey(d)]?.[item.key]).length;
      days.push({ label: new Intl.DateTimeFormat('ar-EG',{weekday:'short'}).format(d), count, today: offset === 0 });
      total += count;
    }
    el.innerHTML = days.map(day => `<div class="week-bar-col"><div class="week-bar ${day.today ? 'today' : ''}" style="height:${Math.max(3,day.count/5*75)}%" title="${arNums(day.count)} من ٥"></div><small>${day.label}</small></div>`).join('');
    $('#week-summary').textContent = `سجّلت ${arNums(total)} صلاة خلال آخر ٧ أيام.`;
    const now = new Date();
    let monthTotal = 0;
    Object.entries(state.prayers).forEach(([key, record]) => {
      if (key.startsWith(`${now.getFullYear()}-${String(now.getMonth()+1).padStart(2,'0')}`)) monthTotal += trackablePrayers.filter(item => record[item.key]).length;
    });
    $('#month-total').textContent = arNums(monthTotal);
  }

  function formatTime(time) {
    if (!time) return '--:--';
    const parts = String(time).split(' ')[0].split(':');
    const h = Number(parts[0]); const m = parts[1] || '00';
    if (!Number.isFinite(h)) return String(time);
    const d = new Date(); d.setHours(h, Number(m), 0, 0);
    return new Intl.DateTimeFormat('ar-EG',{hour:'2-digit',minute:'2-digit',hour12:true}).format(d);
  }

  function getTimeParts(time) {
    const match = String(time || '').match(/(\d{1,2}):(\d{2})/);
    if (!match) return null;
    return { h: Number(match[1]), m: Number(match[2]) };
  }

  function prayerDateTime(time, baseDate = new Date()) {
    const parts = getTimeParts(time);
    if (!parts) return null;
    const date = new Date(baseDate);
    date.setHours(parts.h, parts.m, 0, 0);
    return date;
  }

  function upcomingPrayer() {
    if (!prayerToday?.timings) return null;
    const now = new Date();
    const next = trackablePrayers.map(item => ({ item, at: prayerDateTime(prayerToday.timings[item.key]) })).filter(entry => entry.at && entry.at > now).sort((a,b)=>a.at-b.at)[0];
    if (next) return next;
    const tomorrowFajr = prayerTomorrow?.timings?.Fajr || prayerToday.timings.Fajr;
    const tomorrowDate = new Date(now); tomorrowDate.setDate(now.getDate()+1);
    return { item: trackablePrayers[0], at: prayerDateTime(tomorrowFajr, tomorrowDate), tomorrow: true };
  }

  function updateCountdown() {
    if (!prayerToday?.timings) return;
    const next = upcomingPrayer();
    if (!next?.at) return;
    const diff = Math.max(0, next.at.getTime() - Date.now());
    const hours = Math.floor(diff / 3600000);
    const minutes = Math.floor((diff % 3600000) / 60000);
    const seconds = Math.floor((diff % 60000) / 1000);
    $('#countdown').textContent = `${String(hours).padStart(2,'0')}:${String(minutes).padStart(2,'0')}:${String(seconds).padStart(2,'0')}`;
    $('#next-prayer-name').textContent = next.item.name;
    $('#next-prayer-time').textContent = formatTime(next.tomorrow ? (prayerTomorrow?.timings?.Fajr || prayerToday.timings.Fajr) : prayerToday.timings[next.item.key]);
  }

  function renderHomePrayerStrip() {
    const el = $('#home-prayer-strip');
    if (!el || !prayerToday?.timings) return;
    const record = todayPrayerRecord();
    const next = upcomingPrayer();
    el.innerHTML = prayerItems.map(item => `<div class="prayer-mini ${next?.item.key === item.key ? 'active' : ''} ${record[item.key] ? 'completed' : ''}"><span class="prayer-glyph">${item.icon}</span><strong>${item.name}</strong><small>${formatTime(prayerToday.timings[item.key])}</small></div>`).join('');
  }

  function renderPrayerPage() {
    if (!prayerToday?.timings) return;
    const next = upcomingPrayer();
    $('#prayer-list-grid').innerHTML = prayerItems.map(item => `<article class="prayer-tile ${next?.item.key === item.key ? 'active' : ''}"><span class="prayer-tile-icon">${item.icon}</span><div class="prayer-tile-info"><b>${item.name}</b><small>${item.informational ? 'موعد الشروق' : (next?.item.key === item.key ? 'الصلاة القادمة' : 'موعد الصلاة')}</small></div><strong class="prayer-tile-time">${formatTime(prayerToday.timings[item.key])}</strong></article>`).join('');
    $('#location-title').textContent = state.location.label || 'الموقع الحالي';
    $('#hero-location').textContent = state.location.label || 'الموقع الحالي';
    $('#settings-city-label').textContent = state.location.label || 'الموقع الحالي';
  }

  function dateHijriFromApi(data) {
    const h = data?.date?.hijri;
    if (!h) return '—';
    return `${h.day} ${h.month?.ar || h.month?.en || ''} ${h.year} هـ`;
  }

  async function requestPrayerDate(date) {
    const method = Number(state.method || 5);
    let url;
    if (state.location.kind === 'address' && state.location.address) {
      url = `https://api.aladhan.com/v1/timingsByAddress/${apiDate(date)}?${new URLSearchParams({ address: state.location.address, method: String(method) })}`;
    } else {
      url = `https://api.aladhan.com/v1/timings/${apiDate(date)}?${new URLSearchParams({ latitude: String(state.location.lat), longitude: String(state.location.lon), method: String(method) })}`;
    }
    const response = await fetch(url, { headers: { Accept: 'application/json' } });
    if (!response.ok) throw new Error(`Prayer API ${response.status}`);
    const json = await response.json();
    if (json.code !== 200 || !json.data?.timings) throw new Error('Invalid prayer response');
    return json.data;
  }

  async function loadPrayerTimes() {
    const status = $('#prayer-api-status');
    if (status) status.textContent = 'جارٍ تحديث مواقيت الصلاة…';
    if ($('#prayer-list-grid')) $('#prayer-list-grid').innerHTML = '<div class="panel loading-panel">جارٍ جلب مواقيت الصلاة من المصدر…</div>';
    try {
      const today = new Date(); const tomorrow = new Date(); tomorrow.setDate(today.getDate()+1);
      const [todayData, tomorrowData] = await Promise.all([requestPrayerDate(today), requestPrayerDate(tomorrow)]);
      prayerToday = todayData; prayerTomorrow = tomorrowData;
      $('#hijri-date').textContent = dateHijriFromApi(todayData);
      $('#prayer-api-status').textContent = `طريقة الحساب: ${todayData.meta?.method?.name || 'حسب الإعدادات'}`;
      $('#prayer-page-date').textContent = new Intl.DateTimeFormat('ar-EG',{weekday:'long',day:'numeric',month:'long'}).format(new Date());
      renderPrayerPage(); renderHomePrayerStrip(); updateCountdown();
      showHomeDates();
    } catch (error) {
      console.error('Prayer times unavailable:', error);
      if (status) status.textContent = 'تعذّر الاتصال بمصدر المواقيت';
      $('#prayer-list-grid').innerHTML = '<div class="panel loading-panel">لم نتمكن من تحميل المواقيت. تحقق من اتصال الإنترنت أو جرّب تحديث الصفحة.</div>';
      $('#home-prayer-strip').innerHTML = '<div class="prayer-mini loading-mini">المواقيت غير متاحة الآن — حاول التحديث.</div>';
    }
  }

  function showHomeDates() {
    const now = new Date();
    $('#top-date').textContent = new Intl.DateTimeFormat('ar-EG',{weekday:'short',day:'numeric',month:'short'}).format(now);
    $('#footer-year').textContent = now.getFullYear();
  }

  async function geolocateUser() {
    if (!navigator.geolocation) { showToast('المتصفح لا يدعم تحديد الموقع.'); return; }
    showToast('يرجى السماح بالوصول إلى موقعك.');
    navigator.geolocation.getCurrentPosition(async position => {
      const lat = Number(position.coords.latitude.toFixed(5));
      const lon = Number(position.coords.longitude.toFixed(5));
      state.location = { kind: 'coords', lat, lon, label: 'موقعك الحالي' };
      try {
        const response = await fetch(`https://nominatim.openstreetmap.org/reverse?format=jsonv2&lat=${lat}&lon=${lon}&accept-language=ar`);
        if (response.ok) {
          const data = await response.json();
          const a = data.address || {};
          const city = a.city || a.town || a.village || a.suburb || a.county || 'موقعك الحالي';
          const country = a.country || '';
          state.location.label = [city,country].filter(Boolean).join('، ');
        }
      } catch (e) { /* Coordinates remain usable even when reverse geocoding fails. */ }
      saveState(); await loadPrayerTimes(); showToast('تم تحديث موقع الصلاة.');
    }, error => {
      const messages = {1:'لم يتم منح إذن الموقع. يمكنك إدخال المدينة يدويًا.',2:'تعذّر تحديد الموقع حاليًا.',3:'انتهت مهلة تحديد الموقع.'};
      showToast(messages[error.code] || 'تعذّر تحديد الموقع.');
    }, { enableHighAccuracy: false, timeout: 12000, maximumAge: 300000 });
  }

  async function setManualCity() {
    const address = $('#manual-city').value.trim();
    if (!address) { showToast('اكتب اسم المدينة أولًا.'); return; }
    state.location = { kind: 'address', address, label: address };
    saveState(); await loadPrayerTimes(); showToast('تم تحديث المدينة.');
  }

  function maybeNotifyPrayer() {
    if (!state.notificationEnabled || !('Notification' in window) || Notification.permission !== 'granted' || !prayerToday?.timings) return;
    const now = new Date();
    for (const item of trackablePrayers) {
      const time = prayerDateTime(prayerToday.timings[item.key]);
      if (time && time.getHours() === now.getHours() && time.getMinutes() === now.getMinutes()) {
        const key = `${dateKey()}-${item.key}`;
        if (prayerNoticeKey !== key) {
          prayerNoticeKey = key;
          new Notification('حان وقت الصلاة', { body: `حان الآن موعد صلاة ${item.name}.`, tag: key });
        }
      }
    }
  }

  function createBeads() {
    const orbit = $('#bead-orbit');
    if (!orbit) return;
    orbit.innerHTML = Array.from({length:33}, (_,i) => `<span class="bead" data-bead="${i}" style="--angle:${i*360/33}deg"></span>`).join('');
    updateBeadPosition();
  }

  function updateBeadPosition() {
    const orbit = $('#bead-orbit');
    if (!orbit) return;
    const current = Number(state.tasbeeh.count || 0) % 33;
    orbit.style.transform = `rotate(${current * (360/33)}deg)`;
    $$('.bead', orbit).forEach((bead, i) => bead.classList.toggle('active-bead', i === current));
  }

  function updateTasbeehUI() {
    if (!$('#tasbeeh-count')) return;
    $('#tasbeeh-count').textContent = arNums(state.tasbeeh.count);
    $('#current-dhikr-label').textContent = state.tasbeeh.dhikr;
    $('#goal-counter').textContent = `${arNums(state.tasbeeh.count)} / ${arNums(state.tasbeeh.goal)}`;
    $('#goal-progress-fill').style.width = `${Math.min(100, state.tasbeeh.count / Math.max(1,state.tasbeeh.goal) * 100)}%`;
    $('#tasbeeh-sound').checked = !!state.tasbeeh.sound;
    $$('.dhikr-option').forEach(button => button.classList.toggle('selected', button.dataset.dhikr === state.tasbeeh.dhikr));
    $$('.goal-preset').forEach(button => button.classList.toggle('active', Number(button.dataset.goal) === Number(state.tasbeeh.goal)));
    updateBeadPosition();
  }

  function playClickSound() {
    if (!state.tasbeeh.sound) return;
    try {
      const AudioCtx = window.AudioContext || window.webkitAudioContext;
      if (!AudioCtx) return;
      const context = new AudioCtx();
      const oscillator = context.createOscillator(); const gain = context.createGain();
      oscillator.type = 'sine'; oscillator.frequency.setValueAtTime(760, context.currentTime);
      gain.gain.setValueAtTime(0.035, context.currentTime); gain.gain.exponentialRampToValueAtTime(0.001, context.currentTime + .055);
      oscillator.connect(gain); gain.connect(context.destination); oscillator.start(); oscillator.stop(context.currentTime + .06);
      oscillator.onended = () => context.close();
    } catch (error) { /* Audio is optional. */ }
  }

  function incrementTasbeeh() {
    state.tasbeeh.count = Number(state.tasbeeh.count || 0) + 1;
    playClickSound(); saveState();
    if (state.tasbeeh.count === Number(state.tasbeeh.goal)) showToast('أحسنت، وصلت إلى هدفك. تقبّل الله ذكرك.');
  }

  const adhkar = [
    {id:'morning-1',cat:'morning',text:'أَصْبَحْنَا وَأَصْبَحَ الْمُلْكُ لِلَّهِ، وَالْحَمْدُ لِلَّهِ، لَا إِلَهَ إِلَّا اللَّهُ وَحْدَهُ لَا شَرِيكَ لَهُ، لَهُ الْمُلْكُ وَلَهُ الْحَمْدُ وَهُوَ عَلَى كُلِّ شَيْءٍ قَدِيرٌ.',repeat:1,source:'حصن المسلم — أذكار الصباح والمساء'},
    {id:'morning-2',cat:'morning',text:'سُبْحَانَ اللَّهِ وَبِحَمْدِهِ: عَدَدَ خَلْقِهِ، وَرِضَا نَفْسِهِ، وَزِنَةَ عَرْشِهِ، وَمِدَادَ كَلِمَاتِهِ.',repeat:3,source:'صحيح مسلم (٢٧٢٦) — حصن المسلم'},
    {id:'morning-3',cat:'morning',text:'بِسْمِ اللَّهِ الَّذِي لَا يَضُرُّ مَعَ اسْمِهِ شَيْءٌ فِي الْأَرْضِ وَلَا فِي السَّمَاءِ وَهُوَ السَّمِيعُ الْعَلِيمُ.',repeat:3,source:'سنن أبي داود (٥٠٨٨)، والترمذي (٣٣٨٨)'},
    {id:'morning-4',cat:'morning',text:'سُبْحَانَ اللَّهِ وَبِحَمْدِهِ.',repeat:100,source:'صحيح مسلم (٢٦٩٢) — مائة مرة صباحًا ومساءً'},
    {id:'evening-1',cat:'evening',text:'أَمْسَيْنَا وَأَمْسَى الْمُلْكُ لِلَّهِ، وَالْحَمْدُ لِلَّهِ، لَا إِلَهَ إِلَّا اللَّهُ وَحْدَهُ لَا شَرِيكَ لَهُ، لَهُ الْمُلْكُ وَلَهُ الْحَمْدُ وَهُوَ عَلَى كُلِّ شَيْءٍ قَدِيرٌ.',repeat:1,source:'حصن المسلم — أذكار الصباح والمساء'},
    {id:'evening-2',cat:'evening',text:'بِسْمِ اللَّهِ الَّذِي لَا يَضُرُّ مَعَ اسْمِهِ شَيْءٌ فِي الْأَرْضِ وَلَا فِي السَّمَاءِ وَهُوَ السَّمِيعُ الْعَلِيمُ.',repeat:3,source:'سنن أبي داود (٥٠٨٨)، والترمذي (٣٣٨٨)'},
    {id:'evening-3',cat:'evening',text:'أَسْتَغْفِرُ اللَّهَ وَأَتُوبُ إِلَيْهِ.',repeat:100,source:'صحيح البخاري (٦٣٠٧)، وصحيح مسلم (٢٧٠٢)'},
    {id:'after-1',cat:'after',text:'أَسْتَغْفِرُ اللَّهَ.',repeat:3,source:'صحيح مسلم — الذكر عقب الصلاة'},
    {id:'after-2',cat:'after',text:'اللَّهُمَّ أَنْتَ السَّلَامُ وَمِنْكَ السَّلَامُ تَبَارَكْتَ يَا ذَا الْجَلَالِ وَالْإِكْرَامِ.',repeat:1,source:'صحيح مسلم — الذكر عقب الصلاة'},
    {id:'after-3',cat:'after',text:'سُبْحَانَ اللَّهِ، وَالْحَمْدُ لِلَّهِ، وَاللَّهُ أَكْبَرُ.',repeat:33,source:'صحيح مسلم — التسبيح والتحميد والتكبير عقب الصلاة (كل منها ٣٣ مرة)'},
    {id:'sleep-1',cat:'sleep',text:'بِاسْمِكَ اللَّهُمَّ أَمُوتُ وَأَحْيَا.',repeat:1,source:'صحيح البخاري (٦٣٢٤)'},
    {id:'sleep-2',cat:'sleep',text:'سُبْحَانَ اللَّهِ (٣٣)، وَالْحَمْدُ لِلَّهِ (٣٣)، وَاللَّهُ أَكْبَرُ (٣٤).',repeat:1,source:'صحيح البخاري (٣٧٠٥)، وصحيح مسلم (٢٧٢٧)'},
    {id:'wake-1',cat:'wake',text:'الْحَمْدُ لِلَّهِ الَّذِي أَحْيَانَا بَعْدَمَا أَمَاتَنَا وَإِلَيْهِ النُّشُورُ.',repeat:1,source:'صحيح البخاري (٦٣٢٤)'},
    {id:'home-1',cat:'home',text:'بِسْمِ اللَّهِ وَلَجْنَا، وَبِسْمِ اللَّهِ خَرَجْنَا، وَعَلَى اللَّهِ رَبِّنَا تَوَكَّلْنَا.',repeat:1,source:'سنن أبي داود — دعاء دخول المنزل (يراجع تخريجه)'},
    {id:'dua-1',cat:'dua',text:'رَبَّنَا آتِنَا فِي الدُّنْيَا حَسَنَةً وَفِي الْآخِرَةِ حَسَنَةً وَقِنَا عَذَابَ النَّارِ.',repeat:1,source:'القرآن الكريم — سورة البقرة، الآية ٢٠١'},
    {id:'dua-2',cat:'dua',text:'اللَّهُمَّ إِنِّي أَسْأَلُكَ عِلْمًا نَافِعًا، وَرِزْقًا طَيِّبًا، وَعَمَلًا مُتَقَبَّلًا.',repeat:1,source:'سنن ابن ماجه (٩٢٥) — وحسّنه أهل العلم'},
    {id:'all-1',cat:'all',text:'لَا إِلَهَ إِلَّا اللَّهُ وَحْدَهُ لَا شَرِيكَ لَهُ، لَهُ الْمُلْكُ وَلَهُ الْحَمْدُ وَهُوَ عَلَى كُلِّ شَيْءٍ قَدِيرٌ.',repeat:100,source:'صحيح البخاري (٣٢٩٣)، وصحيح مسلم (٢٦٩١)'},
    {id:'all-2',cat:'all',text:'أَسْتَغْفِرُ اللَّهَ وَأَتُوبُ إِلَيْهِ.',repeat:100,source:'صحيح البخاري (٦٣٠٧)، وصحيح مسلم (٢٧٠٢)'}
  ];
  const categoryNames = {morning:'أذكار الصباح',evening:'أذكار المساء',after:'أذكار بعد الصلاة',sleep:'أذكار النوم',wake:'أذكار الاستيقاظ',home:'أذكار الدخول والخروج',dua:'أدعية من القرآن والسنة',all:'أذكار متنوعة'};

  function adhkarKey(item) { return `${dateKey()}-${item.id}`; }
  function renderAdhkar() {
    const category = selectedAdhkarCategory;
    const list = adhkar.filter(item => category === 'all' ? item.cat === 'all' : item.cat === category);
    $('#adhkar-category-title').textContent = categoryNames[category] || 'الأذكار';
    $('#adhkar-count-label').textContent = `${arNums(list.length)} أذكار`;
    $('#adhkar-grid').innerHTML = list.map(item => {
      const progress = Number(state.adhkarProgress[adhkarKey(item)] || 0);
      const favorite = state.favorites.includes(item.id);
      return `<article class="dhikr-card" data-dhikr-card="${item.id}"><div class="dhikr-card-top"><small>${arNums(item.repeat)} ${item.repeat === 1 ? 'مرة' : 'مرات'}</small><button class="${favorite?'favorited':''}" data-favorite="${item.id}" aria-label="إضافة للمفضلة">${favorite?'★':'☆'}</button></div><p class="dhikr-text">${item.text}</p><div class="dhikr-source">${safeText(item.source)}</div><div class="dhikr-card-bottom"><span class="dhikr-count-info"><b>${arNums(Math.min(progress,item.repeat))}</b> / ${arNums(item.repeat)}</span><div class="dhikr-tools"><button data-copy="${item.id}">نسخ</button><button data-share="${item.id}">مشاركة</button></div><button class="dhikr-count-btn" data-adhkar-count="${item.id}">${progress >= item.repeat ? 'اكتمل ✓' : 'عدّ الذكر +1'}</button></div></article>`;
    }).join('') || '<div class="panel loading-panel">لا توجد أذكار في هذا التصنيف حاليًا.</div>';
    $$('[data-favorite]').forEach(button => button.addEventListener('click', () => toggleFavorite(button.dataset.favorite)));
    $$('[data-adhkar-count]').forEach(button => button.addEventListener('click', () => incrementDhikr(button.dataset.adhkarCount)));
    $$('[data-copy]').forEach(button => button.addEventListener('click', () => copyDhikr(button.dataset.copy)));
    $$('[data-share]').forEach(button => button.addEventListener('click', () => shareDhikr(button.dataset.share)));
    $$('.category-chip').forEach(button => button.classList.toggle('active', button.dataset.category === category));
  }

  function toggleFavorite(id) {
    state.favorites = state.favorites.includes(id) ? state.favorites.filter(x => x !== id) : [...state.favorites, id];
    saveState(); renderAdhkar(); showToast(state.favorites.includes(id) ? 'أضيف إلى المفضلة.' : 'أزيل من المفضلة.');
  }
  function incrementDhikr(id) {
    const item = adhkar.find(x => x.id === id); if (!item) return;
    const key = adhkarKey(item); state.adhkarProgress[key] = Math.min(item.repeat, Number(state.adhkarProgress[key] || 0) + 1);
    saveState(); renderAdhkar();
    if (state.adhkarProgress[key] >= item.repeat) showToast('اكتمل العدد المطلوب لهذا الذكر.');
  }
  async function copyDhikr(id) {
    const item = adhkar.find(x => x.id === id); if (!item) return;
    try { await navigator.clipboard.writeText(item.text); showToast('تم نسخ الذكر.'); }
    catch (error) { showToast('تعذّر النسخ؛ يمكنك تحديد النص ونسخه يدويًا.'); }
  }
  async function shareDhikr(id) {
    const item = adhkar.find(x => x.id === id); if (!item) return;
    if (navigator.share) {
      try { await navigator.share({ title:'ذكر من نور', text:`${item.text}\n\n${item.source}` }); } catch (e) { /* User cancelled share. */ }
    } else copyDhikr(id);
  }

  async function loadQuran() {
    if (quranPages) return renderMushafPage(currentPage);
    $('#mushaf-page').innerHTML = '<div class="page-loader">جارٍ تحميل نص المصحف من المصدر…</div>';
    try {
      const response = await fetch('https://api.alquran.cloud/v1/quran/quran-uthmani');
      if (!response.ok) throw new Error(`Quran API ${response.status}`);
      const json = await response.json();
      if (json.code !== 200 || !json.data?.surahs) throw new Error('Invalid Quran payload');
      surahList = json.data.surahs;
      quranPages = Array.from({length:604},()=>[]);
      surahList.forEach(surah => surah.ayahs.forEach(ayah => {
        const page = Math.min(604,Math.max(1,Number(ayah.page || 1)));
        quranPages[page-1].push({ ...ayah, surahName: surah.name, surahEnglish: surah.englishName, surahNumber: surah.number });
      }));
      buildQuranSelectors();
      renderBookmarks();
      renderMushafPage(currentPage);
      loadAudioEditions();
      const random = await fetch('https://api.alquran.cloud/v1/ayah/random/quran-uthmani');
      if (random.ok) {
        const r = await random.json();
        if (r.code === 200 && r.data) {
          $('#daily-verse-text').textContent = `﴿ ${r.data.text} ﴾`;
          $('#daily-verse-ref').textContent = `سورة ${r.data.surah.name} · آية ${arNums(r.data.numberInSurah)}`;
          $('#play-daily-verse').dataset.ayah = r.data.number;
        }
      }
    } catch (error) {
      console.error('Quran loading failed:', error);
      $('#mushaf-page').innerHTML = '<div class="page-loader">تعذّر تحميل نص القرآن الآن. تحقق من الإنترنت ثم أعد فتح قسم المصحف.</div>';
      $('#daily-verse-text').textContent = 'تعذّر تحميل آية اليوم من المصدر. حاول مرة أخرى لاحقًا.';
    }
  }

  function buildQuranSelectors() {
    $('#surah-select').innerHTML = surahList.map(s => `<option value="${s.number}">${safeText(s.name)}</option>`).join('');
    $('#audio-surah-select').innerHTML = surahList.map(s => `<option value="${s.number}">${safeText(s.name)}</option>`).join('');
    $('#juz-select').innerHTML = Array.from({length:30},(_,i)=>`<option value="${i+1}">الجزء ${arNums(i+1)}</option>`).join('');
    $('#audio-surah-select').value = String(currentAudioSurah);
  }

  function findFirstPage(predicate) {
    for (let i=0;i<(quranPages?.length || 0);i++) if (quranPages[i].some(predicate)) return i+1;
    return 1;
  }

  function renderMushafPage(page, direction = 'next') {
    if (!quranPages) return;
    currentPage = Math.min(604,Math.max(1,Number(page)||1));
    state.lastPage = currentPage;
    const verses = quranPages[currentPage-1] || [];
    if (!verses.length) { $('#mushaf-page').innerHTML = '<div class="page-loader">لا توجد بيانات لهذه الصفحة.</div>'; return; }
    const first = verses[0];
    const firstStartsSurah = first.numberInSurah === 1;
    const header = `<div class="mushaf-page-header"><span>الجزء ${arNums(first.juz)}</span><span>سورة ${safeText(first.surahName)}</span></div>`;
    const title = firstStartsSurah ? `<div class="mushaf-surah-title">سُورَةُ ${safeText(first.surahName)}</div>${first.surahNumber !== 1 && first.surahNumber !== 9 ? '<div class="mushaf-bismillah">بِسْمِ اللَّهِ الرَّحْمَٰنِ الرَّحِيمِ</div>' : ''}` : '';
    const text = verses.map(ayah => `${safeText(ayah.text)} <span class="ayah-mark">۞${arNums(ayah.numberInSurah)}</span>`).join(' ');
    $('#mushaf-page').innerHTML = `${header}${title}<div class="mushaf-text">${text}</div><div class="mushaf-page-footer">— ${arNums(currentPage)} —</div>`;
    $('#mushaf-page').classList.remove('turn-next','turn-prev');
    void $('#mushaf-page').offsetWidth;
    $('#mushaf-page').classList.add(direction === 'prev' ? 'turn-prev' : 'turn-next');
    $('#page-counter').textContent = `صفحة ${arNums(currentPage)} من ٦٠٤`;
    $('#page-jump-input').value = currentPage;
    $('#last-read-label').textContent = `صفحة ${arNums(currentPage)}`;
    $('#surah-select').value = String(first.surahNumber);
    $('#juz-select').value = String(first.juz);
    saveState();
    renderBookmarks();
  }

  function addBookmark() {
    if (!quranPages) { showToast('حمّل المصحف أولًا.'); return; }
    const exists = state.bookmarks.includes(currentPage);
    state.bookmarks = exists ? state.bookmarks.filter(p=>p!==currentPage) : [...state.bookmarks,currentPage].sort((a,b)=>a-b);
    saveState(); renderBookmarks(); showToast(exists ? 'تم حذف العلامة المرجعية.' : 'تم حفظ الصفحة في العلامات.');
  }

  function renderBookmarks() {
    const el = $('#bookmarks-list'); if (!el) return;
    if (!state.bookmarks.length) { el.innerHTML = '<p class="muted empty-state">لا توجد علامات محفوظة بعد.</p>'; return; }
    el.innerHTML = state.bookmarks.map(page => `<div class="bookmark-row"><span>صفحة ${arNums(page)}</span><div><button data-open-bookmark="${page}">فتح</button><button data-remove-bookmark="${page}">×</button></div></div>`).join('');
    $$('[data-open-bookmark]').forEach(button => button.addEventListener('click',()=>renderMushafPage(Number(button.dataset.openBookmark))));
    $$('[data-remove-bookmark]').forEach(button => button.addEventListener('click',()=>{state.bookmarks=state.bookmarks.filter(p=>p!==Number(button.dataset.removeBookmark));saveState();renderBookmarks();}));
  }

  function loadAudioEditions() {
    // The edition below is documented by Al Quran Cloud as an available surah-level audio edition.
    $('#reciter-select').innerHTML = '<option value="ar.alafasy">مشاري العفاسي</option>';
  }

  function playSurah(number = Number($('#audio-surah-select').value || 1)) {
    if (!audioEl) audioEl = $('#quran-audio');
    const surah = Math.min(114,Math.max(1,Number(number)||1));
    const reciter = $('#reciter-select').value || 'ar.alafasy';
    const source = `https://cdn.islamic.network/quran/audio-surah/128/${encodeURIComponent(reciter)}/${surah}.mp3`;
    if (currentAudioSurah === surah && audioEl.src === source && !audioEl.paused) { audioEl.pause(); $('#play-surah').textContent = '▶ استئناف التلاوة'; return; }
    currentAudioSurah = surah; $('#audio-surah-select').value = String(surah);
    audioEl.src = source; audioEl.volume = Number($('#audio-volume').value || .85);
    audioEl.play().then(()=>{$('#play-surah').textContent='Ⅱ إيقاف مؤقت';$('#audio-now').textContent=`تُتلى الآن: ${surahList[surah-1]?.name || `السورة ${arNums(surah)}`}`;}).catch(error=>{console.warn('Audio playback failed:',error);showToast('تعذّر تشغيل التلاوة. تحقق من اتصال الإنترنت.');});
  }

  function setupAudioEvents() {
    audioEl = $('#quran-audio');
    audioEl.addEventListener('play',()=>$('#play-surah').textContent='Ⅱ إيقاف مؤقت');
    audioEl.addEventListener('pause',()=>$('#play-surah').textContent='▶ تشغيل السورة');
    audioEl.addEventListener('ended',()=>{
      if (currentAudioSurah < 114) playSurah(currentAudioSurah+1);
      else { $('#play-surah').textContent='▶ تشغيل السورة'; $('#audio-now').textContent='انتهت التلاوة.'; }
    });
    audioEl.addEventListener('error',()=>{if (audioEl.src) showToast('لم يتوفر ملف التلاوة المطلوب حاليًا.');});
    $('#audio-volume').addEventListener('input',()=>audioEl.volume=Number($('#audio-volume').value));
  }

  function playAyah(number) {
    if (!audioEl || !number) return;
    audioEl.src = `https://cdn.islamic.network/quran/audio/128/ar.alafasy/${number}.mp3`;
    audioEl.play().then(()=>{$('#audio-now').textContent='تُتلى الآية المختارة';showPage('mushaf');}).catch(()=>showToast('تعذّر تشغيل الآية.'));
  }

  function setupFirebase() {
    const cfg = window.NOOR_FIREBASE_CONFIG;
    const valid = cfg && cfg.apiKey && !cfg.apiKey.startsWith('YOUR_') && cfg.projectId && !cfg.projectId.startsWith('YOUR_') && cfg.appId && !cfg.appId.startsWith('YOUR_');
    if (!valid || !window.firebase) {
      $('#auth-status').textContent = 'أنت تستخدم نور كزائر. بياناتك محفوظة على هذا الجهاز فقط. لإتاحة الحسابات والمزامنة، أضف إعدادات Firebase في firebase-config.js.';
      return;
    }
    try {
      if (!firebase.apps.length) firebase.initializeApp(cfg);
      auth = firebase.auth(); firestore = firebase.firestore(); firebaseReady = true;
      auth.onAuthStateChanged(async user => {
        currentFirebaseUser = user || null;
        if (user) {
          $('#auth-status').textContent = `تم تسجيل الدخول: ${user.email || user.displayName || 'حسابك'}. تتم مزامنة بياناتك.`;
          $('#signout').classList.remove('hidden');
          if (user.displayName && (!state.displayName || state.displayName === 'زائر نور')) state.displayName = user.displayName;
          try {
            const doc = await firestore.collection('users').doc(user.uid).get();
            if (doc.exists && doc.data().appData) {
              state = { ...state, ...doc.data().appData, location: { ...state.location, ...(doc.data().appData.location || {}) }, tasbeeh: { ...state.tasbeeh, ...(doc.data().appData.tasbeeh || {}) } };
              localStorage.setItem(STORAGE_KEY, JSON.stringify(state));
              setTheme(state.theme); updateTasbeehUI(); renderPrayerTracker(); renderAdhkar();
            } else scheduleCloudSave();
          } catch (error) { console.warn('Cloud load failed',error); }
          updateHeaderProfile();
        } else {
          $('#auth-status').textContent = 'أنت تستخدم نور كزائر. سجّل الدخول لمزامنة بياناتك بين أجهزتك.';
          $('#signout').classList.add('hidden');
        }
      });
    } catch (error) {
      console.error('Firebase init error',error);
      $('#auth-status').textContent = 'تعذّر تهيئة Firebase. راجع إعدادات المشروع وملف README.';
    }
  }

  function requireFirebase() {
    if (!firebaseReady || !auth) { showToast('تسجيل الحسابات غير مهيأ بعد. أضف إعدادات Firebase أولًا.'); return false; }
    return true;
  }
  async function emailAuth(create) {
    if (!requireFirebase()) return;
    const email = $('#auth-email').value.trim(); const password = $('#auth-password').value;
    if (!email || !password) { showToast('أدخل البريد الإلكتروني وكلمة المرور.'); return; }
    try {
      if (create) await auth.createUserWithEmailAndPassword(email,password);
      else await auth.signInWithEmailAndPassword(email,password);
      showToast(create ? 'تم إنشاء الحساب.' : 'تم تسجيل الدخول.');
    } catch (error) { showToast(firebaseErrorMessage(error)); }
  }
  function firebaseErrorMessage(error) {
    const code = error?.code || '';
    const map = {'auth/invalid-email':'البريد الإلكتروني غير صالح.','auth/user-not-found':'لا يوجد حساب بهذا البريد.','auth/wrong-password':'كلمة المرور غير صحيحة.','auth/invalid-credential':'بيانات الدخول غير صحيحة.','auth/email-already-in-use':'هذا البريد مستخدم بالفعل.','auth/weak-password':'استخدم كلمة مرور أقوى (٦ أحرف على الأقل).','auth/popup-closed-by-user':'تم إغلاق نافذة تسجيل الدخول.','auth/operation-not-allowed':'فعّل طريقة الدخول من لوحة Firebase.','auth/network-request-failed':'تحقق من اتصال الإنترنت.'};
    return map[code] || `تعذّر إكمال العملية (${code || 'خطأ غير معروف'}).`;
  }
  async function socialAuth(providerName) {
    if (!requireFirebase()) return;
    try {
      const provider = providerName === 'google' ? new firebase.auth.GoogleAuthProvider() : new firebase.auth.FacebookAuthProvider();
      await auth.signInWithPopup(provider); showToast('تم تسجيل الدخول.');
    } catch (error) { showToast(firebaseErrorMessage(error)); }
  }

  function bindEvents() {
    $$('[data-page]').forEach(button => button.addEventListener('click',()=>showPage(button.dataset.page)));
    $$('[data-page-link]').forEach(link => link.addEventListener('click',event=>{event.preventDefault();showPage(link.dataset.pageLink);}));
    $('#theme-toggle').addEventListener('click',()=>setTheme(state.theme === 'dark' ? 'light' : 'dark'));
    $('#dark-mode-switch').addEventListener('change',event=>setTheme(event.target.checked ? 'dark':'light'));
    $('#use-location').addEventListener('click',geolocateUser);
    $('#refresh-prayers').addEventListener('click',loadPrayerTimes);
    $('#set-manual-city').addEventListener('click',setManualCity);
    $('#manual-city').addEventListener('keydown',event=>{if(event.key==='Enter')setManualCity();});
    $('#calculation-method').addEventListener('change',event=>{state.method=Number(event.target.value);saveState();loadPrayerTimes();});
    $('#settings-method-shortcut').addEventListener('click',()=>showPage('prayers'));
    $('#tasbeeh-count-button').addEventListener('click',incrementTasbeeh);
    $('#tasbeeh-increment').addEventListener('click',incrementTasbeeh);
    $('#reset-tasbeeh').addEventListener('click',()=>{state.tasbeeh.count=0;saveState();showToast('تم تصفير العدّاد.');});
    $('#tasbeeh-sound').addEventListener('change',event=>{state.tasbeeh.sound=event.target.checked;saveState();});
    $$('.dhikr-option').forEach(button=>button.addEventListener('click',()=>{state.tasbeeh.dhikr=button.dataset.dhikr;state.tasbeeh.count=0;saveState();}));
    $$('.goal-preset').forEach(button=>button.addEventListener('click',()=>{state.tasbeeh.goal=Number(button.dataset.goal);saveState();}));
    $('#set-custom-goal').addEventListener('click',()=>{const goal=Number($('#custom-goal').value);if(!Number.isInteger(goal)||goal<1||goal>100000){showToast('اكتب هدفًا بين ١ و١٠٠٬٠٠٠.');return;}state.tasbeeh.goal=goal;saveState();showToast('تم تحديث هدف التسبيح.');});
    $$('.category-chip').forEach(button=>button.addEventListener('click',()=>{selectedAdhkarCategory=button.dataset.category;renderAdhkar();}));
    $('#prev-page').addEventListener('click',()=>renderMushafPage(currentPage-1,'prev'));
    $('#next-page').addEventListener('click',()=>renderMushafPage(currentPage+1,'next'));
    $('#jump-page').addEventListener('click',()=>renderMushafPage(Number($('#page-jump-input').value)));
    $('#page-jump-input').addEventListener('keydown',event=>{if(event.key==='Enter')renderMushafPage(Number(event.target.value));});
    $('#bookmark-page').addEventListener('click',addBookmark);
    $('#surah-select').addEventListener('change',event=>{if(quranPages)renderMushafPage(findFirstPage(ayah=>ayah.surahNumber===Number(event.target.value)));});
    $('#juz-select').addEventListener('change',event=>{if(quranPages)renderMushafPage(findFirstPage(ayah=>ayah.juz===Number(event.target.value)));});
    $('#play-surah').addEventListener('click',()=>{if(audioEl && audioEl.src && currentAudioSurah===Number($('#audio-surah-select').value) && !audioEl.paused) {audioEl.pause();} else playSurah();});
    $('#audio-surah-select').addEventListener('change',event=>{currentAudioSurah=Number(event.target.value);});
    $('#prev-surah').addEventListener('click',()=>playSurah(Math.max(1,Number($('#audio-surah-select').value)-1)));
    $('#next-surah').addEventListener('click',()=>playSurah(Math.min(114,Number($('#audio-surah-select').value)+1)));
    $('#play-daily-verse').addEventListener('click',()=>playAyah(Number($('#play-daily-verse').dataset.ayah)));
    $('#save-profile').addEventListener('click',()=>{const name=$('#display-name').value.trim();if(!name){showToast('اكتب اسمًا لملفك الشخصي.');return;}state.displayName=name;saveState();showToast('تم حفظ الاسم.');});
    $('#email-signin').addEventListener('click',()=>emailAuth(false));
    $('#email-signup').addEventListener('click',()=>emailAuth(true));
    $('#google-signin').addEventListener('click',()=>socialAuth('google'));
    $('#facebook-signin').addEventListener('click',()=>socialAuth('facebook'));
    $('#reset-password').addEventListener('click',async()=>{if(!requireFirebase())return;const email=$('#auth-email').value.trim();if(!email){showToast('أدخل بريدك الإلكتروني أولًا.');return;}try{await auth.sendPasswordResetEmail(email);showToast('تم إرسال رسالة استعادة كلمة المرور.');}catch(e){showToast(firebaseErrorMessage(e));}});
    $('#signout').addEventListener('click',async()=>{if(!requireFirebase())return;try{await auth.signOut();showToast('تم تسجيل الخروج.');}catch(e){showToast(firebaseErrorMessage(e));}});
    $('#enable-notifications').addEventListener('click',async()=>{if(!('Notification' in window)){showToast('هذا المتصفح لا يدعم إشعارات الويب.');return;}const permission=await Notification.requestPermission();if(permission==='granted'){state.notificationEnabled=true;saveState();showToast('تم تفعيل التذكير أثناء فتح الموقع.');}else showToast('لم يتم السماح بالإشعارات.');});
    // Touch swipe to change page, while preserving vertical scroll.
    let touchStartX=null;
    $('#mushaf-page').addEventListener('touchstart',event=>{touchStartX=event.changedTouches[0].screenX;},{passive:true});
    $('#mushaf-page').addEventListener('touchend',event=>{if(touchStartX===null)return;const dx=event.changedTouches[0].screenX-touchStartX;if(Math.abs(dx)>65)renderMushafPage(currentPage+(dx>0?1:-1),dx>0?'next':'prev');touchStartX=null;},{passive:true});
  }

  function init() {
    document.body.classList.toggle('dark-theme',state.theme==='dark');
    $('#dark-mode-switch').checked=state.theme==='dark';
    $('#theme-toggle').textContent=state.theme==='dark'?'☀':'☾';
    $('#calculation-method').value=String(state.method || 5);
    $('#display-name').value=state.displayName || '';
    $('#manual-city').value=state.location.kind==='address' ? state.location.address : '';
    showHomeDates(); updateHeaderProfile(); createBeads(); updateTasbeehUI(); renderPrayerTracker(); renderAdhkar();
    setupAudioEvents(); bindEvents(); setupFirebase();
    loadPrayerTimes();
    countdownInterval=setInterval(()=>{
      if (dateKey() !== lastLoadedDateKey) {
        lastLoadedDateKey = dateKey(); prayerToday = null; prayerTomorrow = null; prayerNoticeKey = '';
        showHomeDates(); renderPrayerTracker(); loadPrayerTimes();
      }
      updateCountdown(); maybeNotifyPrayer();
    },1000);
  }

  document.addEventListener('DOMContentLoaded',init);
})();
