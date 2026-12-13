// Install guidance (issue #39). Chromium browsers fire
// `beforeinstallprompt` when the app is installable; the event must be
// captured early and can only be shown from a user gesture, so it is
// stashed here and offered as an "Install app" row in Settings. iOS
// Safari never fires it: installing there is manual (Share, then Add to
// Home Screen), so iPhone/iPad visitors get those steps instead. Once
// running as an installed (standalone) app, neither applies. Everything
// is injectable so the classification is unit-testable without a browser.
import { useEffect, useState } from 'preact/hooks';

export type InstallState =
  | 'installed' // already running as the installed app
  | 'promptable' // browser offered an install prompt we can show
  | 'ios-manual' // iOS/iPadOS browser tab: manual Add to Home Screen
  | 'unavailable'; // no install path to offer here

export interface InstallEnv {
  /** matchMedia('(display-mode: standalone)').matches */
  standaloneDisplay: boolean;
  /** navigator.standalone (iOS Home Screen web app) */
  navigatorStandalone?: boolean;
  userAgent: string;
  /** navigator.platform, for iPadOS reporting a desktop Mac agent */
  platform?: string;
  maxTouchPoints?: number;
  hasPrompt: boolean;
}

export function classifyInstall(env: InstallEnv): InstallState {
  if (env.standaloneDisplay || env.navigatorStandalone) return 'installed';
  if (env.hasPrompt) return 'promptable';
  const ios =
    /iPhone|iPad|iPod/.test(env.userAgent) ||
    (env.platform === 'MacIntel' && (env.maxTouchPoints ?? 0) > 1);
  return ios ? 'ios-manual' : 'unavailable';
}

interface BeforeInstallPromptEvent extends Event {
  prompt(): Promise<void>;
  readonly userChoice: Promise<{ outcome: 'accepted' | 'dismissed' }>;
}

let deferred: BeforeInstallPromptEvent | null = null;
let installed = false;
const listeners = new Set<() => void>();

function notify() {
  for (const l of listeners) l();
}

interface InstallEventTarget {
  addEventListener(type: string, listener: (event: Event) => void): void;
}

/** Called once from main.tsx, before the app renders, so an early
 * `beforeinstallprompt` is not missed. */
export function initInstallPrompt(target: InstallEventTarget = window) {
  target.addEventListener('beforeinstallprompt', (event) => {
    // Keep the browser's own mini-infobar out of the way; Settings
    // offers the install instead, when the user goes looking for it.
    event.preventDefault();
    deferred = event as BeforeInstallPromptEvent;
    notify();
  });
  target.addEventListener('appinstalled', () => {
    deferred = null;
    installed = true;
    notify();
  });
}

export function currentInstallState(): InstallState {
  if (installed) return 'installed';
  return classifyInstall({
    standaloneDisplay:
      typeof window !== 'undefined' &&
      typeof window.matchMedia === 'function' &&
      window.matchMedia('(display-mode: standalone)').matches,
    navigatorStandalone: (navigator as { standalone?: boolean }).standalone,
    userAgent: navigator.userAgent,
    platform: navigator.platform,
    maxTouchPoints: navigator.maxTouchPoints,
    hasPrompt: deferred !== null,
  });
}

/** Shows the captured install prompt. The event is single-use, so it is
 * dropped whatever the user chooses. Resolves false when there is no
 * prompt to show. */
export async function promptInstall(): Promise<boolean> {
  const event = deferred;
  if (!event) return false;
  deferred = null;
  notify();
  await event.prompt();
  const choice = await event.userChoice;
  if (choice.outcome === 'accepted') installed = true;
  notify();
  return true;
}

export function useInstallState(): InstallState {
  const [state, setState] = useState<InstallState>(() => currentInstallState());
  useEffect(() => {
    const update = () => setState(currentInstallState());
    listeners.add(update);
    update();
    return () => void listeners.delete(update);
  }, []);
  return state;
}
