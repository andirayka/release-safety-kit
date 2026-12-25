const { getDefaultConfig } = require('expo/metro-config');

const config = getDefaultConfig(__dirname);

// These two values are inlined into the bundle, so they have to be part of Metro's cache key.
// Without this an export can silently reuse the previous variant's code.
config.cacheVersion = [
  config.cacheVersion,
  process.env.EXPO_PUBLIC_RELEASE,
  process.env.EXPO_PUBLIC_FAULT,
].join('|');

module.exports = config;
