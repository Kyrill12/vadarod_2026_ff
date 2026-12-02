import { createHash, createPublicKey, randomBytes, randomInt, randomUUID, timingSafeEqual, verify } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { BankError } from './bank.mjs';
import { formatMoney } from '../public/money.js';

const codeLifetime = 5 * 60_000;
const challengeLifetime = 5 * 60_000;
const attempts = 3;
// The demo bank has no SMS gateway: messages go to the terminal and back to the app, which shows them as an incoming SMS.
const demoPhone = '+375 (29) •••-••-17';
const digest = (code) => createHash('sha256').update(code).digest();

// FINPILOT_SMS_PREVIEW=0 keeps the code off the network: anyone who can reach the server (a shared Wi-Fi in LAN mode)
// would otherwise read it from the response. The code is then only in the server terminal.
function sendSms(text) {
    console.log(`[SMS → ${demoPhone}] ${text}`);
    if (process.env.FINPILOT_SMS_PREVIEW === '0') {
        return { to: demoPhone, text: 'Код отправлен. В демо-версии SMS не уходит на телефон: код показан в терминале сервера.' };
    }
    return { to: demoPhone, text };
}

function publicKeyFrom(base64) {
    const raw = Buffer.from(base64, 'base64');
    if (raw.length !== 32) throw new BankError('Открытый ключ устройства должен быть ключом Ed25519.');
    return createPublicKey({ key: { kty: 'OKP', crv: 'Ed25519', x: raw.toString('base64url') }, format: 'jwk' });
}

const dates = new Intl.DateTimeFormat('ru-RU', { day: 'numeric', month: 'long', year: 'numeric', timeZone: 'UTC' });
const dateText = (date) => dates.format(new Date(`${date}T00:00:00Z`));

// What the phone shows and signs: every field the payment depends on, when it runs, a one-time nonce and a deadline.
function signedText(order, nonce, expiresAt, executeOn) {
    return [
        'ФинПилот: подтверждение платежа',
        `Поручение: ${order.id}`,
        `Счёт списания: ${order.account_id}`,
        `Получатель: ${order.counterparty_name} (${order.counterparty_id})`,
        `Документ: ${order.document_ref ?? '—'}`,
        `Сумма: ${formatMoney(order.amount_minor)} (${order.amount_minor} коп.)`,
        `Исполнить: ${executeOn ? `${dateText(executeOn)} (${executeOn})` : 'сразу'}`,
        `Одноразовый код: ${nonce}`,
        `Действует до: ${expiresAt}`,
    ].join('\n');
}

export function createConfirmations(file) {
    const devices = existsSync(file) ? JSON.parse(readFileSync(file, 'utf8')) : {};
    const codes = new Map();
    const challenges = new Map();
    const save = () => {
        mkdirSync(dirname(file), { recursive: true });
        writeFileSync(file, JSON.stringify(devices, null, 2));
    };

    function issueCode(key, text, executeOn = null) {
        const code = String(randomInt(0, 1_000_000)).padStart(6, '0');
        codes.set(key, { digest: digest(code), expires: Date.now() + codeLifetime, attempts: 0, executeOn });
        return { sms: sendSms(text(code)), expiresAt: new Date(Date.now() + codeLifetime).toISOString() };
    }

    function checkCode(key, code, executeOn = null) {
        const entry = codes.get(key);
        if (!entry || entry.expires < Date.now()) {
            codes.delete(key);
            throw new BankError('Код истёк или не запрашивался. Запросите новый код.', 410);
        }
        // A code sent for "pay now" must not approve a scheduled payment, and the other way round.
        if (entry.executeOn !== executeOn) throw new BankError('Этот код выдан для другого подтверждения. Запросите новый код.', 409);
        if (typeof code !== 'string' || !/^\d{6}$/.test(code)) throw new BankError('Введите 6 цифр из SMS.');
        if (!timingSafeEqual(entry.digest, digest(code))) {
            entry.attempts += 1;
            const left = attempts - entry.attempts;
            if (!left) codes.delete(key);
            throw new BankError(left ? `Неверный код. Осталось попыток: ${left}.` : 'Неверный код. Попытки закончились, запросите новый код.', 403);
        }
        codes.delete(key);
    }

    function draftOnly(order) {
        if (order.status !== 'draft') throw new BankError('Подтвердить можно только черновик.', 409);
        if (order.blocked) throw new BankError(order.warnings?.[0] ?? 'Этот платёж нельзя провести.', 409);
    }

    return {
        // A new phone becomes trusted only after the owner enters the code sent to the company's phone.
        registerDevice({ deviceId, publicKey, name }) {
            if (typeof deviceId !== 'string' || !/^[a-z0-9-]{8,64}$/i.test(deviceId)) throw new BankError('Некорректный идентификатор устройства.');
            if (typeof publicKey !== 'string') throw new BankError('Не передан открытый ключ устройства.');
            publicKeyFrom(publicKey);
            const label = typeof name === 'string' && name.trim() ? name.trim().slice(0, 60) : 'Телефон';
            devices[deviceId] = { publicKey, name: label, status: 'pending', createdAt: new Date().toISOString() };
            save();
            return { status: 'pending', ...issueCode(`device:${deviceId}`,
                (code) => `ФинПилот: код ${code} для привязки устройства «${label}» к подписи платежей. Никому не сообщайте код.`) };
        },
        verifyDevice({ deviceId, code }) {
            if (!devices[deviceId]) throw new BankError('Устройство не найдено. Начните привязку заново.', 404);
            checkCode(`device:${deviceId}`, code);
            devices[deviceId].status = 'active';
            save();
            return { status: 'active' };
        },
        deviceStatus(deviceId) {
            return { status: devices[deviceId]?.status ?? 'unknown' };
        },
        sms(order, executeOn = null) {
            draftOnly(order);
            const what = executeOn ? `Автоплатёж ${dateText(executeOn)}: ${formatMoney(order.amount_minor)}` : `Платёж ${formatMoney(order.amount_minor)}`;
            return issueCode(`order:${order.id}`, (code) => `ФинПилот: код ${code}. ${what} ` +
                `получателю «${order.counterparty_name}». Никому не сообщайте код.`, executeOn);
        },
        challenge(order, executeOn = null) {
            draftOnly(order);
            const challengeId = randomUUID();
            const nonce = randomBytes(16).toString('hex');
            const expiresAt = new Date(Date.now() + challengeLifetime).toISOString();
            const text = signedText(order, nonce, expiresAt, executeOn);
            challenges.set(challengeId, { orderId: order.id, nonce, expiresAt, text, executeOn });
            return { challengeId, text, expiresAt };
        },
        // Throws unless the order carries a valid SMS code or a signature from a bound device,
        // given for this very moment of execution: now (executeOn null) or a scheduled date.
        check(order, proof, executeOn = null) {
            draftOnly(order);
            if (proof?.method === 'sms') return checkCode(`order:${order.id}`, proof.code, executeOn);
            if (proof?.method !== 'signature') throw new BankError('Подтвердите платёж кодом из SMS или цифровой подписью.', 401);
            const device = devices[proof.deviceId];
            if (device?.status !== 'active') throw Object.assign(new BankError('Устройство не привязано к подписи платежей.', 403), { code: 'device_unknown' });
            const challenge = challenges.get(proof.challengeId);
            challenges.delete(proof.challengeId);
            if (!challenge || challenge.orderId !== order.id || challenge.executeOn !== executeOn || Date.parse(challenge.expiresAt) < Date.now()) {
                throw new BankError('Запрос на подпись устарел. Подпишите платёж ещё раз.', 410);
            }
            // Rebuild the text from the order as it is now: a changed amount, payee or date breaks the signature.
            const text = signedText(order, challenge.nonce, challenge.expiresAt, executeOn);
            const signature = Buffer.from(typeof proof.signature === 'string' ? proof.signature : '', 'base64');
            if (text !== challenge.text || signature.length !== 64 || !verify(null, Buffer.from(text), publicKeyFrom(device.publicKey), signature)) {
                throw new BankError('Цифровая подпись не прошла проверку. Платёж не проведён.', 403);
            }
        },
    };
}
