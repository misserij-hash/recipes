/**
 * Firebase Auth (Google Sign-In) + Firestore Enterprise sync module for Recipe Index Cook Logs.
 * Loaded dynamically from app.js so the core PWA stays 100% functional offline even if CDN assets fail.
 */

const FIREBASE_SDK_VERSION = '11.6.0';
const FIREBASE_CDN_BASE = `https://www.gstatic.com/firebasejs/${FIREBASE_SDK_VERSION}`;

export const OperationType = Object.freeze({
  CREATE: 'create',
  UPDATE: 'update',
  DELETE: 'delete',
  LIST: 'list',
  GET: 'get',
  WRITE: 'write'
});

const COOK_DATE_RE = /^[0-9]{4}-(0[1-9]|1[0-2])-(0[1-9]|[12][0-9]|3[01])$/;
const SLUG_RE = /^[a-z0-9-]+$/;
const POPUP_FALLBACK_CODES = new Set([
  'auth/popup-blocked',
  'auth/popup-closed-by-user',
  'auth/cancelled-popup-request',
  'auth/unauthorized-domain'
]);

let sdk = null;
let appInstance = null;
let authInstance = null;
let dbInstance = null;
let logsUnsubscribe = null;
let authUnsubscribe = null;
let listeners = {
  onAuthChange: null,
  onLogsChange: null,
  onSyncError: null
};

export function getStandaloneSignInUrl() {
  const url = new URL(window.location.href);
  if (url.hostname === '127.0.0.1') {
    url.hostname = 'localhost';
  }
  return url.toString();
}

export function isEmbeddedContext() {
  try {
    return window.self !== window.top;
  } catch (_) {
    return true;
  }
}

export function isPopupFallbackError(err) {
  return Boolean(err && typeof err.code === 'string' && POPUP_FALLBACK_CODES.has(err.code));
}

export function handleFirestoreError(error, operationType, path) {
  const u = authInstance ? authInstance.currentUser : null;
  const errInfo = {
    error: error instanceof Error ? error.message : String(error),
    operationType,
    path,
    authInfo: {
      userId: u ? u.uid : null,
      email: u ? u.email : null,
      emailVerified: u ? u.emailVerified : null,
      isAnonymous: u ? u.isAnonymous : null,
      tenantId: u ? u.tenantId : null,
      providerInfo: u && Array.isArray(u.providerData)
        ? u.providerData.map((p) => ({ providerId: p.providerId, email: p.email }))
        : []
    }
  };
  console.error('Firestore Error: ', JSON.stringify(errInfo));
  throw new Error(JSON.stringify(errInfo));
}

function normalizeCookLogUpdates({ recipeTitle, cookedOn, note, scale }) {
  const cleanTitle = String(recipeTitle || '').trim().slice(0, 200);
  if (!cleanTitle) {
    throw new Error('Recipe title is required.');
  }

  const cleanDate = String(cookedOn || '').trim();
  if (!COOK_DATE_RE.test(cleanDate)) {
    throw new Error('Please choose a valid date (YYYY-MM-DD).');
  }

  const cleanNote = String(note == null ? '' : note).trim().slice(0, 2000);
  const numScale = Number(scale);
  const cleanScale = Number.isFinite(numScale) && numScale >= 0.25 && numScale <= 10 ? numScale : 1;

  return {
    recipeTitle: cleanTitle,
    cookedOn: cleanDate,
    note: cleanNote,
    scale: cleanScale
  };
}

function normalizeCookLogInput(input) {
  const cleanSlug = String(input.recipeSlug || '').trim();
  if (!cleanSlug || cleanSlug.length > 120 || !SLUG_RE.test(cleanSlug)) {
    throw new Error('Invalid recipe identifier.');
  }
  return {
    recipeSlug: cleanSlug,
    ...normalizeCookLogUpdates(input)
  };
}

function runFirestoreWrite(writePromise, operationType, path) {
  const guarded = writePromise.catch((err) => {
    try {
      handleFirestoreError(err, operationType, path);
    } catch (wrapped) {
      if (listeners.onSyncError) listeners.onSyncError(wrapped, err);
      throw wrapped;
    }
  });

  if (typeof navigator !== 'undefined' && navigator.onLine === false) {
    guarded.catch(() => {});
    return Promise.resolve({ queuedOffline: true });
  }

  return new Promise((resolve, reject) => {
    let settled = false;
    const timer = setTimeout(() => {
      if (!settled) {
        settled = true;
        resolve({ queuedOffline: true });
      }
    }, 2500);

    guarded.then(
      () => {
        clearTimeout(timer);
        if (!settled) {
          settled = true;
          resolve({ queuedOffline: false });
        }
      },
      (err) => {
        clearTimeout(timer);
        if (!settled) {
          settled = true;
          reject(err);
        }
      }
    );
  });
}

function serializeDoc(docSnap) {
  const d = docSnap.data() || {};
  const createdMs = d.createdAt && typeof d.createdAt.toMillis === 'function'
    ? d.createdAt.toMillis()
    : Date.now();
  const updatedMs = d.updatedAt && typeof d.updatedAt.toMillis === 'function'
    ? d.updatedAt.toMillis()
    : createdMs;

  return {
    id: docSnap.id,
    ownerId: String(d.ownerId || ''),
    recipeSlug: String(d.recipeSlug || ''),
    recipeTitle: String(d.recipeTitle || ''),
    cookedOn: String(d.cookedOn || ''),
    note: typeof d.note === 'string' ? d.note : '',
    scale: typeof d.scale === 'number' && Number.isFinite(d.scale) ? d.scale : 1,
    createdAtMs: createdMs,
    updatedAtMs: updatedMs,
    pendingSync: Boolean(docSnap.metadata && docSnap.metadata.hasPendingWrites)
  };
}

function attachLogsListener(user) {
  if (logsUnsubscribe) {
    logsUnsubscribe();
    logsUnsubscribe = null;
  }
  if (!user || !dbInstance || !sdk) return;

  const { collection, query, where, onSnapshot } = sdk.firestore;
  const q = query(
    collection(dbInstance, 'cookLogs'),
    where('ownerId', '==', user.uid)
  );

  logsUnsubscribe = onSnapshot(
    q,
    { includeMetadataChanges: true },
    (snapshot) => {
      const logs = [];
      snapshot.forEach((docSnap) => {
        logs.push(serializeDoc(docSnap));
      });
      if (listeners.onLogsChange) {
        listeners.onLogsChange(logs, {
          fromCache: Boolean(snapshot.metadata && snapshot.metadata.fromCache),
          hasPendingWrites: Boolean(snapshot.metadata && snapshot.metadata.hasPendingWrites)
        });
      }
    },
    (err) => {
      try {
        handleFirestoreError(err, OperationType.LIST, 'cookLogs');
      } catch (wrapped) {
        if (listeners.onSyncError) listeners.onSyncError(wrapped, err);
      }
    }
  );
}

export async function initCloudSync({ onAuthChange, onLogsChange, onSyncError } = {}) {
  listeners = {
    onAuthChange: onAuthChange || null,
    onLogsChange: onLogsChange || null,
    onSyncError: onSyncError || null
  };

  if (authInstance && dbInstance) {
    if (listeners.onAuthChange) {
      listeners.onAuthChange(authInstance.currentUser);
    }
    return { ready: true };
  }

  const cfgResp = await fetch('./firebase-applet-config.json');
  if (!cfgResp.ok) {
    throw new Error(`Could not load firebase-applet-config.json (HTTP ${cfgResp.status})`);
  }
  const firebaseConfig = await cfgResp.json();
  if (!firebaseConfig || !firebaseConfig.apiKey || !firebaseConfig.projectId) {
    throw new Error('Firebase configuration is incomplete.');
  }

  const [appMod, authMod, fsMod] = await Promise.all([
    import(`${FIREBASE_CDN_BASE}/firebase-app.js`),
    import(`${FIREBASE_CDN_BASE}/firebase-auth.js`),
    import(`${FIREBASE_CDN_BASE}/firebase-firestore.js`)
  ]);

  sdk = { app: appMod, auth: authMod, firestore: fsMod };

  appInstance = appMod.initializeApp(firebaseConfig);
  authInstance = authMod.getAuth(appInstance);

  const databaseId = firebaseConfig.firestoreDatabaseId || '(default)';
  try {
    dbInstance = fsMod.initializeFirestore(
      appInstance,
      {
        localCache: fsMod.persistentLocalCache({
          tabManager: fsMod.persistentMultipleTabManager()
        })
      },
      databaseId
    );
  } catch (_) {
    dbInstance = fsMod.getFirestore(appInstance, databaseId);
  }

  if (authUnsubscribe) authUnsubscribe();
  authUnsubscribe = authMod.onAuthStateChanged(authInstance, (user) => {
    if (listeners.onAuthChange) {
      listeners.onAuthChange(user);
    }
    if (user) {
      attachLogsListener(user);
    } else {
      if (logsUnsubscribe) {
        logsUnsubscribe();
        logsUnsubscribe = null;
      }
      if (listeners.onLogsChange) {
        listeners.onLogsChange([], { fromCache: false, hasPendingWrites: false });
      }
    }
  });

  return { ready: true };
}

export function getCurrentUser() {
  return authInstance ? authInstance.currentUser : null;
}

export async function signInWithGoogle() {
  const standaloneUrl = new URL(window.location.href);
  if (standaloneUrl.hostname === '127.0.0.1') {
    standaloneUrl.hostname = 'localhost';
    window.location.replace(standaloneUrl.toString());
    return null;
  }

  if (!authInstance || !sdk) {
    throw new Error('Cloud sync is unavailable while offline.');
  }

  const provider = new sdk.auth.GoogleAuthProvider();
  const result = await sdk.auth.signInWithPopup(authInstance, provider);
  return result.user;
}

export async function signOutUser() {
  if (!authInstance || !sdk) return;
  if (logsUnsubscribe) {
    logsUnsubscribe();
    logsUnsubscribe = null;
  }
  await sdk.auth.signOut(authInstance);
}

export async function createCookLog(entry) {
  if (!authInstance || !dbInstance || !sdk) {
    throw new Error('Cloud sync is still initializing. Please try again in a moment.');
  }

  let user = authInstance.currentUser;
  if (!user) {
    user = await signInWithGoogle();
    if (!user) return null;
  }

  const clean = normalizeCookLogInput(entry);
  const { collection, doc, setDoc, serverTimestamp } = sdk.firestore;
  const ref = doc(collection(dbInstance, 'cookLogs'));
  const payload = {
    ownerId: user.uid,
    recipeSlug: clean.recipeSlug,
    recipeTitle: clean.recipeTitle,
    cookedOn: clean.cookedOn,
    note: clean.note,
    scale: clean.scale,
    createdAt: serverTimestamp(),
    updatedAt: serverTimestamp()
  };

  const res = await runFirestoreWrite(setDoc(ref, payload), OperationType.CREATE, `cookLogs/${ref.id}`);
  return { id: ref.id, queuedOffline: res.queuedOffline };
}

export async function updateCookLog(logId, updates) {
  if (!authInstance || !dbInstance || !sdk) {
    throw new Error('Cloud sync is unavailable.');
  }
  const user = authInstance.currentUser;
  if (!user) {
    throw new Error('Please sign in to edit a cook log.');
  }
  const cleanId = String(logId || '').trim();
  if (!cleanId) throw new Error('Missing cook log ID.');

  const clean = normalizeCookLogUpdates(updates);
  const { doc, updateDoc, serverTimestamp } = sdk.firestore;
  const ref = doc(dbInstance, 'cookLogs', cleanId);

  return runFirestoreWrite(
    updateDoc(ref, {
      recipeTitle: clean.recipeTitle,
      cookedOn: clean.cookedOn,
      note: clean.note,
      scale: clean.scale,
      updatedAt: serverTimestamp()
    }),
    OperationType.UPDATE,
    `cookLogs/${cleanId}`
  );
}

export async function deleteCookLog(logId) {
  if (!authInstance || !dbInstance || !sdk) {
    throw new Error('Cloud sync is unavailable.');
  }
  const user = authInstance.currentUser;
  if (!user) {
    throw new Error('Please sign in to delete a cook log.');
  }
  const cleanId = String(logId || '').trim();
  if (!cleanId) throw new Error('Missing cook log ID.');

  const { doc, deleteDoc } = sdk.firestore;
  const ref = doc(dbInstance, 'cookLogs', cleanId);

  return runFirestoreWrite(
    deleteDoc(ref),
    OperationType.DELETE,
    `cookLogs/${cleanId}`
  );
}
