// MOVE ON – 2-step verification (email code now; SMS needs a provider, see sendSms)
const functions = require('firebase-functions/v1');
const admin = require('firebase-admin');
const nodemailer = require('nodemailer');
const crypto = require('crypto');
admin.initializeApp();
const db = admin.firestore();
const hash = (code, uid) => crypto.createHash('sha256').update(code + ':' + uid).digest('hex');

async function sendMail(to, code) {
  const t = nodemailer.createTransport({
    service: 'gmail',
    auth: { user: process.env.GMAIL_USER, pass: process.env.GMAIL_PASS }
  });
  await t.sendMail({
    from: `MOVE ON <${process.env.GMAIL_USER}>`, to,
    subject: 'Your MOVE ON verification code',
    text: `Your code is ${code}. It is valid for 10 minutes. Do not share it with anyone.`
  });
}
// Plug in your SMS provider here (MSG91, Twilio, etc.) and send `code` to `to`.
async function sendSms(to, code) { throw new Error('SMS provider not configured'); }

exports.otp = functions.region('asia-south1')
  .runWith({ secrets: ['GMAIL_USER', 'GMAIL_PASS'] })
  .https.onRequest(async (req, res) => {
    res.set('Access-Control-Allow-Origin', '*');
    res.set('Access-Control-Allow-Headers', 'Content-Type, Authorization');
    if (req.method === 'OPTIONS') return res.status(204).send('');
    if (req.method !== 'POST') return res.status(405).send('');
    try {
      const m = /^Bearer (.+)$/.exec(req.get('Authorization') || '');
      if (!m) return res.status(401).send('');
      const uid = (await admin.auth().verifyIdToken(m[1])).uid;
      const { channel, code } = req.body || {};
      if (!['email', 'mobile'].includes(channel)) return res.status(400).send('');
      const ref = db.doc('otp/' + uid);

      if (req.path.endsWith('/send')) {
        const old = await ref.get();
        if (old.exists && Date.now() - old.data().sent < 30000) return res.status(429).send('');
        const u = (await db.doc('users/' + uid).get()).data() || {};
        const to = u[channel];                       // always the registered contact
        if (!to) return res.status(400).send('');
        const c = String(crypto.randomInt(100000, 1000000));
        await ref.set({ hash: hash(c, uid), exp: Date.now() + 600000, tries: 0, sent: Date.now() });
        if (channel === 'email') await sendMail(to, c); else await sendSms(to, c);
        return res.status(200).send('ok');
      }
      if (req.path.endsWith('/verify')) {
        const d = (await ref.get()).data();
        if (!d || d.exp < Date.now() || d.tries >= 5) return res.status(400).send('');
        if (d.hash !== hash(String(code || ''), uid)) {
          await ref.update({ tries: d.tries + 1 });
          return res.status(400).send('');
        }
        await ref.delete();
        return res.status(200).send('ok');
      }
      res.status(404).send('');
    } catch (e) { console.error(e); res.status(500).send(''); }
  });
