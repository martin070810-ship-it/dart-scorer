// Firebase config for online two-player play.
//
// Online play is OPTIONAL. Until you fill this in, the "Play online" / "Join
// game" buttons just show a hint and the app works exactly as before (local,
// offline, localStorage).
//
// To enable it (one-time, free):
//   1. Go to https://console.firebase.google.com → create a project.
//   2. Build → Realtime Database → Create database (start in *locked* mode).
//   3. In the Rules tab, paste (capability model — a room/pool is reachable only
//      by someone who knows its unguessable code; the lists aren't enumerable):
//        {
//          "rules": {
//            "rooms": { "$room": { ".read": true, ".write": true } },
//            "pool":  { "$pool": { ".read": true, ".write": true } }
//          }
//        }
//   4. Project settings (⚙) → "Your apps" → add a Web app (</>), then copy the
//      `firebaseConfig` values it gives you into the object below.
//
// `databaseURL` is the important one for Realtime Database — make sure it's set.

export const firebaseConfig = {
  apiKey: 'AIzaSyANK8oVWhjM60REgnas2yxbmt9aJkVB_BQ',
  authDomain: 'dart-scorer-f8740.firebaseapp.com',
  databaseURL: 'https://dart-scorer-f8740-default-rtdb.europe-west1.firebasedatabase.app',
  projectId: 'dart-scorer-f8740',
  storageBucket: 'dart-scorer-f8740.firebasestorage.app',
  messagingSenderId: '786492020985',
  appId: '1:786492020985:web:527b7db734af7902c1aa28',
};

// True once the config has at least the Realtime Database URL filled in.
export function isConfigured() {
  return typeof firebaseConfig.databaseURL === 'string'
    && firebaseConfig.databaseURL.trim().length > 0;
}
