// Firebase config for online two-player play.
//
// Online play is OPTIONAL. Until you fill this in, the "Play online" / "Join
// game" buttons just show a hint and the app works exactly as before (local,
// offline, localStorage).
//
// To enable it (one-time, free):
//   1. Go to https://console.firebase.google.com → create a project.
//   2. Build → Realtime Database → Create database (start in *locked* mode).
//   3. In the Rules tab, paste (capability model — a room is reachable only by
//      someone who knows its unguessable code; the room list is NOT listable):
//        {
//          "rules": {
//            "rooms": {
//              "$room": { ".read": true, ".write": true }
//            }
//          }
//        }
//   4. Project settings (⚙) → "Your apps" → add a Web app (</>), then copy the
//      `firebaseConfig` values it gives you into the object below.
//
// `databaseURL` is the important one for Realtime Database — make sure it's set.

export const firebaseConfig = {
  apiKey: '',
  authDomain: '',
  databaseURL: '',
  projectId: '',
  appId: '',
};

// True once the config has at least the Realtime Database URL filled in.
export function isConfigured() {
  return typeof firebaseConfig.databaseURL === 'string'
    && firebaseConfig.databaseURL.trim().length > 0;
}
