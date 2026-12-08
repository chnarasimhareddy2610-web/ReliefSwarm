import { getApps, initializeApp } from 'firebase-admin/app';
import { getAuth } from 'firebase-admin/auth';
import { getFirestore } from 'firebase-admin/firestore';
import { getStorage } from 'firebase-admin/storage';

/** Firebase Admin (modular API, firebase-admin v12+). Uses application default credentials. */
const app = getApps()[0] ?? initializeApp({ projectId: process.env.FIREBASE_PROJECT_ID });

export const auth = getAuth(app);
export const db = getFirestore(app);
export const storage = getStorage(app);
