'use strict';

// Erfundenes Telegram-Token für die Tests. Bewusst zusammengesetzt: am Stück
// im Quelltext hält GitHubs Secret-Scanning es für ein echtes, geleaktes Token.
const TG_SECRET = 'AAHdqTcvCH1vGWJxfSeofSAs0K5PALDsaw';
const TG_TOKEN = ['123456789', TG_SECRET].join(':');

module.exports = { TG_TOKEN, TG_SECRET };
