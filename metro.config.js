const { getDefaultConfig } = require('expo/metro-config');

// The local dev server (`expo start`) serves a fixed runtime version: see runtimeVersionFor in
// app.config.ts. The expo-updates process that reads the config inherits this variable. Exports,
// EAS builds and EAS Update run other commands, so they keep the fingerprint. This file is no
// fingerprint input (package.json scripts are), so the flag lives here.
if (process.argv[2] === 'start') process.env.ROADWISE_DEV_SERVER = '1';

// No resolver override here: the old RoadCash app is a sibling directory, and Metro's hierarchical
// lookup only walks ancestors, so it can never resolve packages out of that tree.
module.exports = getDefaultConfig(__dirname);
