/* Вход через Google и синхронизация оценок с Firestore (отдельный Firebase-проект этого сайта).
   Хранение: lisbon/{uid} = { name, ratings: {точка: {r, note, t}}, custom: {id: {lat, lon, n, t, del}} }.
   Читать коллекцию могут только адреса из правил Firestore; писать каждый может только в свой документ.
   Что с чем сливать, решает app.js через window.__cloudHooks — здесь только связь с Firebase. */
(function () {
  'use strict';
  const FB = window.FB, hooks = window.__cloudHooks;

  // Настройки веб-приложения из консоли Firebase (Project settings → Your apps → firebaseConfig).
  // Это публичные идентификаторы, не секреты: доступ к данным ограничивают правила Firestore (firestore.rules).
  // Если заменить на null, входа и облака на сайте не будет — оценки останутся только в браузере.
  const CONFIG = {
    apiKey: 'AIzaSyBLJKWkkqHx2vcStWXd2LFCgAEiF7enuIg',
    authDomain: 'lisbon-ezhdanov.firebaseapp.com',
    projectId: 'lisbon-ezhdanov',
    appId: '1:349870369466:web:25401f9b88dbc3ee213083',
  };
  // Локальная проверка на эмуляторе Firebase: http://localhost:…/?emu=1 (на сайте не срабатывает).
  const EMU = /^(localhost|127\.0\.0\.1)$/.test(location.hostname) && new URLSearchParams(location.search).has('emu');
  if (!FB || !hooks || (!CONFIG && !EMU)) return;

  const app = FB.initializeApp(EMU ? { apiKey: 'demo-key', authDomain: 'localhost', projectId: 'demo-lisbon' } : CONFIG);
  const auth = FB.getAuth(app), db = FB.getFirestore(app);
  if (EMU) {
    FB.connectAuthEmulator(auth, 'http://127.0.0.1:9099', { disableWarnings: true });
    FB.connectFirestoreEmulator(db, '127.0.0.1', 8080);
  }
  const COL = 'lisbon';

  // Идентификаторы точек содержат точки («38.7080,-9.2229»); в именах полей Firestore заменяем их на «_».
  const enc = (id) => id.replace(/\./g, '_'), dec = (k) => k.replace(/_/g, '.');
  const mapKeys = (m, f) => { const o = {}; Object.keys(m || {}).forEach((k) => { o[f(k)] = m[k]; }); return o; };
  const denied = (e) => e && e.code === 'permission-denied';

  let user = null, unsub = null;

  FB.onAuthStateChanged(auth, (u) => {
    if (unsub) { unsub(); unsub = null; }
    user = u;
    hooks.user(u ? { uid: u.uid, name: u.displayName || '', email: u.email || '' } : null);
    if (!u) { hooks.status('off'); return; }
    hooks.status('connecting');
    unsub = FB.onSnapshot(FB.collection(db, COL), { includeMetadataChanges: true }, (snap) => {
      if (user !== u) return;
      const docs = {};
      snap.forEach((d) => {
        const v = d.data();
        docs[d.id] = { name: v.name || '', ratings: mapKeys(v.ratings, dec), custom: mapKeys(v.custom, dec) };
      });
      const cached = snap.metadata.fromCache;
      // Пустой снимок из кэша означает «сервер ещё не ответил», а не «данных нет» — его пропускаем.
      if (!cached || Object.keys(docs).length) hooks.docs(docs, u.uid, !cached || !!docs[u.uid]);
      hooks.status(cached ? 'offline' : snap.metadata.hasPendingWrites ? 'saving' : 'synced');
    }, (e) => { if (user === u) hooks.status(denied(e) ? 'denied' : 'error'); });
  });

  const api = {
    signIn() {
      const p = new FB.GoogleAuthProvider();
      p.setCustomParameters({ prompt: 'select_account' });
      return FB.signInWithPopup(auth, p);
    },
    signOut() { return FB.signOut(auth); },
    // payload: { ratings: {id: запись}, custom: {id: запись} } — только изменившиеся записи.
    // Пустые объекты не отправляем: при merge пустая карта заменила бы всё поле целиком.
    push(payload) {
      if (!user) return Promise.resolve(false);
      const body = { name: user.displayName || '', updated: FB.serverTimestamp() };
      ['ratings', 'custom'].forEach((k) => { if (payload[k] && Object.keys(payload[k]).length) body[k] = mapKeys(payload[k], enc); });
      if (!body.ratings && !body.custom) return Promise.resolve(true);
      return FB.setDoc(FB.doc(db, COL, user.uid), body, { merge: true })
        .then(() => true, (e) => { hooks.status(denied(e) ? 'denied' : 'error'); return false; });
    },
  };
  if (EMU) {
    api.emuSignIn = (sub, email, name) => FB.signInWithCredential(auth,
      FB.GoogleAuthProvider.credential(JSON.stringify({ sub, email, email_verified: true, name })));
    api.emuRawWrite = (uid, body) => FB.setDoc(FB.doc(db, COL, uid), body, { merge: true });
  }
  hooks.ready(api);
})();
