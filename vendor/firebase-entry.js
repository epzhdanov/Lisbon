// Source of vendor/firebase.js — the parts of the Firebase SDK this site uses, bundled into one file.
// Rebuild after changing it (in a folder with `npm i firebase esbuild`):
//   npx esbuild vendor/firebase-entry.js --bundle --minify --format=iife --target=es2019 --outfile=vendor/firebase.js
import { initializeApp } from 'firebase/app';
import {
  getAuth, GoogleAuthProvider, signInWithPopup, signInWithCredential, signOut, onAuthStateChanged, connectAuthEmulator,
} from 'firebase/auth';
import {
  getFirestore, collection, doc, setDoc, onSnapshot, serverTimestamp, connectFirestoreEmulator,
} from 'firebase/firestore';

window.FB = {
  initializeApp, getAuth, GoogleAuthProvider, signInWithPopup, signInWithCredential, signOut, onAuthStateChanged,
  connectAuthEmulator, getFirestore, collection, doc, setDoc, onSnapshot, serverTimestamp, connectFirestoreEmulator,
};
