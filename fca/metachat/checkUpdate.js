"use strict";
// Auto-update disabled by Percy at akash's deployment: the FCA is vendored in
// this repo, so it must never download/replace itself or restart the bot.
async function checkForFCAUpdate() { return false; }
async function updateNpmPackage() { return false; }
async function updateUserPackageJson() { return false; }
function compareVersions(a, b) { return 0; }
module.exports = { checkForFCAUpdate, updateNpmPackage, updateUserPackageJson, compareVersions };
