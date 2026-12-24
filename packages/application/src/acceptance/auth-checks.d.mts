/** Signs up an account whose email and password can be typed into the app's own form. */
export declare const signUpAccount: (
  base: string,
  name: string,
) => Promise<{ readonly email: string; readonly password: string }>;
