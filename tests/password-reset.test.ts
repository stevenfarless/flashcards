/**
 * Password reset (#276): the Firebase provider must call the SDK's
 * sendPasswordResetEmail with the app's Auth instance and the entered
 * address, and must let Firebase's errors reach the session (which maps
 * auth/user-not-found to the neutral confirmation; that mapping is
 * covered in tests/auth-accounts.test.ts). The SDK and the app config
 * module are mocked, so no network or real project is touched.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';

const sendPasswordResetEmail = vi.fn(async () => {});
const fakeAuth = { name: 'fake-auth' };

vi.mock('firebase/auth', () => ({
  sendPasswordResetEmail: (...args: unknown[]) => sendPasswordResetEmail(...(args as [])),
}));

vi.mock('../src/firebase', () => ({
  getFirebaseAuth: async () => fakeAuth,
  isFirebaseConfigured: () => true,
}));

import { FirebaseAuthProvider } from '../src/core/auth';

describe('FirebaseAuthProvider.sendPasswordReset', () => {
  beforeEach(() => {
    sendPasswordResetEmail.mockClear();
    sendPasswordResetEmail.mockResolvedValue(undefined);
  });

  it('calls sendPasswordResetEmail with the Auth instance and the address', async () => {
    const provider = new FirebaseAuthProvider();
    await provider.sendPasswordReset('a@example.com');
    expect(sendPasswordResetEmail).toHaveBeenCalledTimes(1);
    expect(sendPasswordResetEmail).toHaveBeenCalledWith(fakeAuth, 'a@example.com');
  });

  it('propagates Firebase errors unchanged for the session to map', async () => {
    const failure = Object.assign(new Error('no such user'), { code: 'auth/user-not-found' });
    sendPasswordResetEmail.mockRejectedValue(failure);
    const provider = new FirebaseAuthProvider();
    await expect(provider.sendPasswordReset('nobody@example.com')).rejects.toBe(failure);
  });
});
