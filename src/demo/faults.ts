// Only for the demo: these two values are baked into a bundle at export time, so that
// "version 2.2 has a bug" is a real, separately published bundle. A real app has no such file.
export const RELEASE = process.env.EXPO_PUBLIC_RELEASE || '1.0';
export const FAULT = process.env.EXPO_PUBLIC_FAULT || '';
