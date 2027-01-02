'use strict';
// Rider accounts: Google's Firebase over its plain web API, so nothing has to be
// loaded from outside. Logging in is needed once; the phone remembers it, also
// without internet.
const Account = (() => {
    const KEY = 'motocomm.account';
    const AUTH = 'https://identitytoolkit.googleapis.com/v1/accounts:';
    let config = null;      // { apiKey, projectId, googleClientId }
    let me = load();        // { uid, email, refreshToken, name, bike, photo }
    let idToken = '';
    let validUntil = 0;

    function load() {
        try { return JSON.parse(localStorage.getItem(KEY)); } catch { return null; }
    }
    function save() {
        try { me ? localStorage.setItem(KEY, JSON.stringify(me)) : localStorage.removeItem(KEY); } catch { /* private mode: until the page closes */ }
    }

    const JSON_TYPE = { 'Content-Type': 'application/json' };
    const MESSAGES = {
        EMAIL_EXISTS: 'There is already an account with that email. Log in instead.',
        INVALID_LOGIN_CREDENTIALS: 'That email and password don\u2019t match. Check both, or reset your password.',
        INVALID_PASSWORD: 'That email and password don\u2019t match. Check both, or reset your password.',
        EMAIL_NOT_FOUND: 'There is no account with that email yet. Create one.',
        INVALID_EMAIL: 'That doesn\u2019t look like an email address.',
        WEAK_PASSWORD: 'Use a password of at least 6 characters.',
        TOO_MANY_ATTEMPTS_TRY_LATER: 'Too many tries. Wait a few minutes, then try again.',
        USER_DISABLED: 'This account is switched off.',
    };

    async function call(url, body, options = {}) {
        let res;
        try {
            res = await fetch(url, { method: 'POST', headers: JSON_TYPE, body: body && JSON.stringify(body), signal: AbortSignal.timeout(15000), ...options });
        } catch {
            throw new Error('No internet. Check your connection and try again.');
        }
        const data = await res.json().catch(() => ({}));
        if (res.ok) return data;
        const code = String((data.error && data.error.message) || res.status).split(' ')[0];
        throw Object.assign(new Error(MESSAGES[code] || `Something went wrong (${code}). Try again.`), { status: res.status });
    }
    const auth = (action, body) => call(`${AUTH}${action}?key=${config.apiKey}`, body);

    function remember(token, refreshToken, seconds) {
        idToken = token;
        validUntil = Date.now() + (seconds - 300) * 1000;
        me.refreshToken = refreshToken;
    }

    /** Proof of login for the server, renewed when needed. */
    async function token() {
        if (!me) throw new Error('Log in first.');
        if (Date.now() < validUntil) return idToken;
        try {
            const res = await call(`https://securetoken.googleapis.com/v1/token?key=${config.apiKey}`, null,
                { headers: {}, body: new URLSearchParams({ grant_type: 'refresh_token', refresh_token: me.refreshToken }) });
            remember(res.id_token, res.refresh_token, res.expires_in);
            save();
            return idToken;
        } catch (e) {
            if (e.status === 400) { logOut(); throw new Error('Please log in again.'); } // account removed, or password changed
            throw e;
        }
    }

    const FIELDS = ['name', 'bike', 'photo'];
    async function profile(method, values) {
        const fields = values && Object.fromEntries(FIELDS.map((k) => [k, { stringValue: values[k] || '' }]));
        const url = `https://firestore.googleapis.com/v1/projects/${config.projectId}/databases/(default)/documents/users/${me.uid}`;
        const res = await call(url, null, { method, headers: { ...JSON_TYPE, Authorization: `Bearer ${await token()}` }, body: fields && JSON.stringify({ fields }) });
        for (const k of FIELDS) me[k] = (res.fields && res.fields[k] && res.fields[k].stringValue) || '';
        save();
    }

    /** After any way of logging in. `values` is the profile of a new rider. */
    async function enter(res, values) {
        me = { uid: res.localId, email: res.email || '', name: '', bike: '', photo: '' };
        try {
            remember(res.idToken, res.refreshToken, res.expiresIn);
            if (!values) await profile('GET').catch((e) => { if (e.status !== 404) throw e; });
            if (!me.name) await profile('PATCH', values || { name: (res.displayName || me.email.split('@')[0]).slice(0, 24) });
        } catch (e) {
            logOut();
            throw e;
        }
    }

    function logOut() { me = null; idToken = ''; validUntil = 0; save(); }

    /** A square JPEG small enough to send along to every rider. */
    async function shrinkPhoto(file) {
        const img = await createImageBitmap(file);
        const side = Math.min(img.width, img.height);
        const canvas = document.createElement('canvas');
        canvas.width = canvas.height = 256;
        canvas.getContext('2d').drawImage(img, (img.width - side) / 2, (img.height - side) / 2, side, side, 0, 0, 256, 256);
        for (let quality = 0.85; quality > 0.1; quality -= 0.15) {
            const photo = canvas.toDataURL('image/jpeg', quality);
            if (photo.length <= 30000) return photo;
        }
        throw new Error('That photo can\u2019t be used. Try another one.');
    }

    return {
        get me() { return me; },
        setup(c) { config = c; },
        signUp: async (email, password, values) => enter(await auth('signUp', { email, password, returnSecureToken: true }), values),
        logIn: async (email, password) => enter(await auth('signInWithPassword', { email, password, returnSecureToken: true })),
        google: async (credential) => enter(await auth('signInWithIdp', { postBody: `id_token=${credential}&providerId=google.com`, requestUri: location.origin, returnSecureToken: true })),
        resetPassword: (email) => auth('sendOobCode', { requestType: 'PASSWORD_RESET', email }),
        saveProfile: (values) => profile('PATCH', values),
        token, logOut, shrinkPhoto,
    };
})();
