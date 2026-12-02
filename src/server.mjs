import { createServer } from 'node:http';
import { createHash, randomUUID, timingSafeEqual } from 'node:crypto';
import { networkInterfaces } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { BankError, openBank } from './bank.mjs';
import { createConfirmations } from './confirmations.mjs';
import { createAudit } from './audit.mjs';
import { createBankApi } from './bank-api.mjs';
import { createPlanStore, findRecurring, plannedFor } from './recurring.mjs';
import { cashForecast } from './cash-forecast.mjs';
import { addDays, createAutopay } from './autopay.mjs';
import { analyticsAgent, financeAgent, orchestratorAgent } from './agents.mjs';
import { listReminders, notificationPayload } from './reminders.mjs';
import { pushSubscription, startPushReminders } from './push-reminders.mjs';
import { transcribe, voiceStatus } from './voice.mjs';
import { createPlans } from './plans.mjs';
import { statementReport } from './report.mjs';
import { createBankV1 } from './bank-v1.mjs';
import { keepLocalModelWarm } from './chat-provider.mjs';

const port = Number(process.env.PORT || 4173);
// Opt-in for the mobile app: a phone on the same Wi-Fi reaches the server by the computer's IP address.
const lan = process.env.FINPILOT_LAN === '1';
const configuredOrigin = process.env.FINPILOT_PUBLIC_ORIGIN || process.env.RENDER_EXTERNAL_URL;
const publicUrl = configuredOrigin ? new URL(configuredOrigin) : null;
const accessToken = process.env.FINPILOT_ACCESS_TOKEN?.trim();
if (process.env.RENDER === 'true' && !publicUrl) {
    throw new Error('Для Render требуется публичный HTTPS-адрес.');
}
if (publicUrl && (publicUrl.protocol !== 'https:' ||
    ![publicUrl.origin, publicUrl.origin + '/'].includes(configuredOrigin) ||
    !/^[!-~]{32,128}$/.test(accessToken ?? ''))) {
    throw new Error('Для публичного сервера задайте HTTPS origin и случайный FINPILOT_ACCESS_TOKEN длиной 32–128 символов.');
}
const hash = (value) => createHash('sha256').update(value).digest();
const accessHash = publicUrl ? hash(`Bearer ${accessToken}`) : null;
const localHosts = new Set([`127.0.0.1:${port}`, `localhost:${port}`]);
// An IP literal cannot be a rebinding domain, so LAN mode accepts only those besides localhost.
const lanHost = new RegExp(`^\\d{1,3}(?:\\.\\d{1,3}){3}:${port}$`);
const allowedHost = (host) => localHosts.has(host) || (lan && lanHost.test(host ?? ''));
// Expo's web preview serves the mobile app from its own dev server on this computer.
// Port 8081, or the next free one up to 8089 when 8081 is taken.
const mobileWebOrigin = /^http:\/\/(?:localhost|127\.0\.0\.1):808[1-9]$/;
const bank = openBank();
// Bound phones live next to the bank database, so a fresh database also starts with no trusted devices.
const localFile = (name) => process.env.FINPILOT_DB
    ? join(dirname(resolve(process.env.FINPILOT_DB)), name)
    : fileURLToPath(new URL(`../.local/${name}`, import.meta.url));
const confirmations = createConfirmations(localFile('devices.json'));
const plans = createPlanStore(localFile('planned.json'));
const audit = createAudit(localFile('audit.jsonl'));
const tariffs = createPlans(localFile('plan.json'), bank);
// One bank API per client: the account (or the payment order) in a request says whose data it is.
const apis = new Map();
function apiOf(scope) {
    if (!apis.has(scope.company.id)) apis.set(scope.company.id, createBankApi(scope));
    return apis.get(scope.company.id);
}
const apiFor = (accountId) => apiOf(bank.forAccount(accountId));
// Requests without an account start with the first client's first account.
const defaultAccount = () => bank.clients()[0].first_account;
const orderFacts = (order) => ({ order_id: order.id, account_id: order.account_id, counterparty: order.counterparty_name,
    document_ref: order.document_ref, amount_minor: order.amount_minor });
const autopay = createAutopay(localFile('autopay.json'), bank);
autopay.runDue();
// Actions that need an active plan: after the Start trial they wait for a paid one.
// Reading, the plans screen, cancelling and the demo clock stay open; the chat answers with its own message.
const paidActions = /^\/api\/(?:autopay\/prepare|recurring\/(?:plan|unplan)|voice\/transcribe|accounts|transfers|bills|orders\/[\w-]+\/(?:confirm|approve|sms|challenge))$/;
const isDate = (value) => typeof value === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(value);
// Orders approved in advance show as scheduled until their date.
const withSchedule = (data) => {
    const scheduled = autopay.scheduledOrders(data.accountId);
    return data.orders.map((order) => scheduled.has(order.id) ? { ...order, status: 'scheduled', scheduled_date: scheduled.get(order.id) } : order);
};
const sendReminders = startPushReminders(bank);

// Sends a confirmed draft to the bank. Shared by the app and /api/v1, so both leave the same audit trail.
function executeOrder(order, method) {
    const api = `POST /bank/v1/payments/${order.id}/execute`;
    try {
        let booked;
        try {
            booked = apiFor(order.account_id).client.post(`/payments/${order.id}/execute`);
        } catch (error) {
            audit.log({ type: 'api_call', api, account_id: order.account_id, status: error.status, code: error.code });
            if (error.status < 500) throw error;
            throw Object.assign(new BankError(`Банк не принял платёж: сервис исполнения вернул ошибку ${error.status}. ` +
                'Платёж не отправлен, деньги не списаны, черновик сохранён. Повторите подтверждение через минуту — понадобится новый код.', 503),
            { code: error.code });
        }
        audit.log({ type: 'payment_sent', api, ...orderFacts(booked), status: booked.status, transaction_id: booked.booked_transaction_id });
        orchestratorAgent.noteConfirmation(order, { method, booked });
        return booked;
    } catch (error) {
        audit.log({ type: 'payment_failed', ...orderFacts(order), reason: error.message, failure_code: error.code ?? null, result: 'not_sent' });
        orchestratorAgent.noteConfirmation(order, { method, failure: error.message });
        throw error;
    }
}
// The bank API in the organisers' format (/api/v1/...), over the same demo bank. Signing pays only with a one-time code.
const bankV1 = createBankV1({ bank, file: localFile('bank-v1.json'), confirmations, executeOrder, audit, orderFacts,
    checkActive: () => tariffs.checkActive() });

// The product is the mobile app; the old web version in public/ is no longer served, the server address says where to go.
const homePage = `<!doctype html>
<html lang="ru"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>ФинПилот</title></head>
<body><h1>ФинПилот</h1><p>Сервер работает. ФинПилот — мобильное приложение: откройте его на телефоне через Expo Go или в симуляторе.</p></body></html>`;
const headers = {
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff',
    'Content-Security-Policy': "default-src 'self'; frame-ancestors 'self'; base-uri 'none'; form-action 'self'",
};

function send(response, status, value, contentType = 'application/json; charset=utf-8') {
    response.writeHead(status, { ...headers, 'Content-Type': contentType });
    response.end(contentType.startsWith('application/json') ? JSON.stringify(value) : value);
}

async function input(request) {
    if (!/^application\/json(?:\s*;|$)/i.test(request.headers['content-type'] ?? '')) {
        throw new BankError('Ожидается JSON.', 415);
    }
    const chunks = [];
    let size = 0;
    // Keep the socket open so the caller can receive the 413 response.
    for await (const chunk of request.iterator({ destroyOnReturn: false })) {
        size += chunk.length;
        if (size > 8192) throw new BankError('Запрос слишком длинный.', 413);
        chunks.push(chunk);
    }
    try {
        return JSON.parse(Buffer.concat(chunks).toString('utf8'));
    } catch {
        throw new BankError('Некорректный JSON.');
    }
}

const server = createServer(async (request, response) => {
    try {
        const { host, origin } = request.headers;
        if (request.method === 'GET' && request.url === '/healthz') {
            send(response, 200, { ok: true });
            return;
        }
        const mobileWeb = !publicUrl && mobileWebOrigin.test(origin ?? '');
        if (mobileWeb) response.setHeader('Access-Control-Allow-Origin', origin);
        response.setHeader('Vary', 'Origin');
        if (publicUrl ? host !== publicUrl.host : !allowedHost(host)) throw new BankError('Адрес не поддерживается.', 400);
        const requestOrigin = publicUrl?.origin ?? `http://${host}`;
        const url = new URL(request.url, requestOrigin);
        const { pathname } = url;
        if (!publicUrl && (pathname === '/api/voice/status' || pathname === '/api/voice/transcribe')) {
            response.once('finish', () => console.log(`[Voice] ${request.method} ${pathname}: HTTP ${response.statusCode}`));
        }
        if (accessHash && !timingSafeEqual(accessHash, hash(request.headers.authorization ?? ''))) {
            throw new BankError('Введите код доступа к ФинПилоту.', 401);
        }
        if (request.method === 'OPTIONS' && mobileWeb) {
            response.writeHead(204, { ...headers, 'Access-Control-Allow-Methods': 'GET, POST',
                'Access-Control-Allow-Headers': 'Content-Type', 'Access-Control-Max-Age': '600' });
            response.end();
            return;
        }
        if (request.method === 'POST' && origin && origin !== requestOrigin && !mobileWeb) {
            throw new BankError('Запрос должен быть отправлен из приложения.', 403);
        }
        if (pathname.startsWith('/api/v1/')) {
            const body = ['POST', 'PATCH'].includes(request.method) ? await input(request) : null;
            const result = await bankV1.handle(request.method, pathname, url.searchParams, request.headers, body);
            if (request.headers['x-request-id']) response.setHeader('X-Request-ID', String(request.headers['x-request-id']).slice(0, 100));
            for (const [name, value] of Object.entries(result.headers ?? {})) response.setHeader(name, value);
            send(response, result.status, result.body);
            return;
        }
        if (request.method === 'POST' && paidActions.test(pathname)) tariffs.checkActive();
        if (request.method === 'GET' && pathname === '/') {
            send(response, 200, homePage, 'text/html; charset=utf-8');
        } else if (request.method === 'GET' && pathname === '/api/reminders') {
            send(response, 200, { publicKey: bank.push.keys.publicKey,
                events: listReminders(bank).map((event) => ({ ...event, notification: notificationPayload(event) })) });
        } else if (request.method === 'POST' && pathname === '/api/reminders/subscribe') {
            const subscription = pushSubscription(await input(request));
            if (!subscription) throw new BankError('Этот браузер не поддерживает фоновую подписку.');
            bank.push.add(subscription);
            send(response, 200, { enabled: true });
            sendReminders();
        } else if (request.method === 'POST' && pathname === '/api/reminders/unsubscribe') {
            const { endpoint } = await input(request) ?? {};
            if (typeof endpoint !== 'string') throw new BankError('Подписка не указана.');
            bank.push.remove(endpoint);
            send(response, 200, { enabled: false });
        } else if (request.method === 'GET' && pathname === '/api/clients') {
            // The organisers' clients with accounts, for the client switcher; each opens on its first account.
            send(response, 200, { clients: bank.clients().map((row) => ({ id: row.id, name: row.name, accounts: row.account_count,
                account_id: row.first_account })) });
        } else if (request.method === 'GET' && pathname === '/api/dashboard') {
            const data = financeAgent.snapshot(bank, url.searchParams.get('account') || defaultAccount());
            const planned = plannedFor(data, plans.list(data.accountId));
            const orders = withSchedule(data);
            send(response, 200, { ...data, orders, summary: analyticsAgent.summary(data),
                planned, forecast: cashForecast({ ...data, orders }, planned), tariff: tariffs.status() });
        } else if (request.method === 'GET' && pathname === '/api/autopay') {
            const data = financeAgent.snapshot(bank, url.searchParams.get('account') || defaultAccount());
            send(response, 200, autopay.list(data, plans.list(data.accountId)));
        } else if (request.method === 'POST' && pathname === '/api/autopay/prepare') {
            const { accountId, itemId } = await input(request) ?? {};
            if (typeof accountId !== 'string' || typeof itemId !== 'string') throw new BankError('Не указан платёж.');
            const data = financeAgent.snapshot(bank, accountId);
            tariffs.checkAutopay(autopay.approvedCount(itemId));
            send(response, 200, autopay.prepare(data, plans.list(accountId), itemId));
        } else if (request.method === 'POST' && pathname === '/api/autopay/cancel') {
            const { accountId, itemId } = await input(request) ?? {};
            if (typeof accountId !== 'string' || typeof itemId !== 'string') throw new BankError('Не указан платёж.');
            send(response, 200, autopay.cancel(accountId, itemId));
        } else if (request.method === 'POST' && pathname === '/api/clock') {
            // Demo clock: move the business date, credit the client payments that arrive and run the autopayments that fall due.
            const { days } = await input(request) ?? {};
            if (!Number.isInteger(days) || days === 0 || Math.abs(days) > 31) throw new BankError('Перевести дату можно на 1–31 день вперёд или назад.');
            const { date, receipts } = bank.setBusinessDate(addDays(bank.company.business_date, days));
            for (const receipt of receipts) {
                audit.log({ type: 'receipt_booked', account_id: receipt.account_id, counterparty: receipt.counterparty_name,
                    document_ref: receipt.document_ref, amount_minor: receipt.amount_minor, date: receipt.expected_date });
            }
            const arrived = receipts.map(({ account_id, counterparty_name, document_ref, amount_minor }) =>
                ({ accountId: account_id, title: counterparty_name, document_ref, amount_minor }));
            send(response, 200, { date, done: autopay.runDue(), arrived });
        } else if (request.method === 'GET' && pathname === '/api/recurring') {
            const data = financeAgent.snapshot(bank, url.searchParams.get('account') || defaultAccount());
            send(response, 200, { ...findRecurring(data), planned: plannedFor(data, plans.list(data.accountId)) });
        } else if (request.method === 'POST' && /^\/api\/recurring\/(plan|unplan)$/.test(pathname)) {
            const { accountId, key, date, amountMinor } = await input(request) ?? {};
            if (typeof accountId !== 'string') throw new BankError('Не указан счёт.');
            const data = financeAgent.snapshot(bank, accountId);
            // Only a payment the server itself found in the statement can be planned.
            const suggestion = findRecurring(data).suggestions.find((entry) => entry.key === key);
            if (!suggestion) throw new BankError('Такой регулярный платёж не найден в выписке.', 404);
            const list = pathname.endsWith('/plan') ? plans.add(accountId, suggestion, { date, amountMinor })
                : plans.remove(accountId, key, suggestion.month);
            send(response, 200, { planned: plannedFor(data, list) });
        } else if (request.method === 'GET' && pathname === '/api/voice/status') {
            // Answers 200 either way: the app shows the maintenance message instead of a connection error.
            send(response, 200, await voiceStatus());
        } else if (request.method === 'POST' && pathname === '/api/voice/transcribe') {
            const result = await transcribe(request, { check: tariffs.checkVoice, spend: tariffs.spendVoice });
            // Recordings are recognised only by the local model, so the audio stays on this computer.
            audit.log({ type: 'voice_recognized', service: result.service, audio_left_server: false, seconds: result.seconds });
            send(response, 200, result);
        } else if (request.method === 'POST' && pathname === '/api/chat') {
            const { message, accountId, conversationId } = await input(request) ?? {};
            if (typeof message !== 'string' || !message.trim() || message.length > 800 || typeof accountId !== 'string') {
                throw new BankError('Введите сообщение длиной до 800 символов и выберите счёт.');
            }
            // Every message to the assistant counts against the plan's weekly allowance, except "почему?" and service commands.
            // After the Start trial even they are refused: spend() answers with the trial message first.
            const spent = orchestratorAgent.isService(message) && !tariffs.status().trial.expired ? { allowed: true } : tariffs.spend();
            if (!spent.allowed) {
                audit.log({ type: 'plan_limit', account_id: accountId, plan: spent.plan.id, limit: spent.plan.weekly_requests, result: 'refused' });
                send(response, 200, { ...tariffs.limitReply(spent), tariff: tariffs.status() });
                return;
            }
            const id = conversationId === undefined ? undefined
                : typeof conversationId === 'string' && /^[a-f\d-]{36}$/u.test(conversationId) ? conversationId : randomUUID();
            const since = new Date().toISOString();
            const answer = await orchestratorAgent.answer(apiFor(accountId).client, accountId, message.trim(), audit, tariffs.plan(), {
                conversationId: id,
                decorate(data) {
                    data.orders = withSchedule(data);
                    return plannedFor(data, plans.list(data.accountId));
                },
            });
            const { clarification, ...result } = answer;
            // What the model got for this message, as the audit recorded it: the app shows it under the answer.
            const ai = audit.list(20).filter((entry) => entry.type === 'ai_request' && entry.at >= since).reverse()
                .map(({ provider, purpose, text, masked, left_server }) => ({ provider, purpose, text, masked, left_server }));
            send(response, 200, { ...result, ai, conversationId: id, tariff: tariffs.status() });
        } else if (request.method === 'GET' && pathname === '/api/report') {
            // Statement export, a Pro and Max feature: CSV that Excel opens as is.
            tariffs.checkReports();
            const data = financeAgent.snapshot(bank, url.searchParams.get('account') || defaultAccount());
            const { csv, filename } = statementReport(data, analyticsAgent.summary(data));
            audit.log({ type: 'report_exported', account_id: data.accountId, rows: data.transactions.length });
            response.writeHead(200, { ...headers, 'Content-Type': 'text/csv; charset=utf-8',
                'Content-Disposition': `attachment; filename="${filename}"` });
            response.end(csv);
        } else if (request.method === 'GET' && pathname === '/api/plan') {
            send(response, 200, tariffs.status());
        } else if (request.method === 'POST' && pathname === '/api/plan') {
            const { plan } = await input(request) ?? {};
            const before = tariffs.status().plan.id;
            const result = tariffs.choose(plan);
            audit.log({ type: 'plan_changed', actor: 'user', from: before, to: result.plan.id });
            send(response, 200, result);
        } else if (request.method === 'POST' && pathname === '/api/accounts') {
            const { name, openingBalanceMinor, accountId } = await input(request) ?? {};
            tariffs.checkNewAccount();
            const account = apiFor(accountId ?? defaultAccount()).client.post('/accounts', { name, opening_balance_minor: openingBalanceMinor ?? 0 });
            audit.log({ type: 'account_opened', actor: 'user', account_id: account.id, name: account.name, number: account.number,
                opening_balance_minor: account.opening_balance_minor ?? openingBalanceMinor ?? 0 });
            send(response, 201, account);
        } else if (request.method === 'POST' && pathname === '/api/transfers') {
            // A transfer by account number becomes an ordinary draft: the money moves only after an SMS code or a signature.
            const { accountId, number, name, amountMinor, documentRef } = await input(request) ?? {};
            if (typeof accountId !== 'string') throw new BankError('Не указан счёт списания.');
            const api = apiFor(accountId).client;
            const payee = api.post('/counterparties', { account_number: number, name });
            const order = api.post('/payments', { account_id: accountId, counterparty_id: payee.id, amount_minor: amountMinor,
                document_ref: typeof documentRef === 'string' && documentRef.trim() ? documentRef.trim().slice(0, 40) : null });
            audit.log({ type: 'draft_created', channel: 'transfer', ...orderFacts(order), to_number: payee.account_number, warnings: order.warnings });
            send(response, 201, order);
        } else if (request.method === 'POST' && pathname === '/api/bills') {
            const { accountId, counterpartyId, number, name, amountMinor, dueDate, documentRef, category } = await input(request) ?? {};
            if (typeof accountId !== 'string') throw new BankError('Не указан счёт.');
            const api = apiFor(accountId).client;
            const payeeId = counterpartyId ?? api.post('/counterparties', { account_number: number, name }).id;
            const bill = api.post(`/accounts/${encodeURIComponent(accountId)}/obligations`, { counterparty_id: payeeId,
                amount_minor: amountMinor, due_date: dueDate, document_ref: documentRef, category });
            audit.log({ type: 'bill_added', actor: 'user', account_id: accountId, bill_id: bill.id, counterparty: bill.counterparty_name,
                document_ref: bill.document_ref, amount_minor: bill.amount_minor, due_date: bill.due_date });
            send(response, 201, bill);
        } else if (request.method === 'GET' && /^\/api\/transactions\/[\w-]+$/.test(pathname)) {
            const accountId = url.searchParams.get('account') || defaultAccount();
            const entry = apiFor(accountId).client.get(`/accounts/${encodeURIComponent(accountId)}/transactions/${pathname.split('/')[3]}`);
            // How the client confirmed the payment, from the audit trail.
            const confirmed = entry.order && audit.list(2000).find((event) => event.type === 'payment_confirmed' && event.order_id === entry.order.id);
            send(response, 200, { ...entry, confirmation: confirmed ? { method: confirmed.method, at: confirmed.at } : null });
        } else if (request.method === 'GET' && pathname === '/api/audit') {
            send(response, 200, { entries: audit.list(Math.min(Number(url.searchParams.get('limit')) || 50, 500)) });
        } else if (request.method === 'POST' && /^\/api\/orders\/[a-z0-9_-]+\/cancel$/i.test(pathname)) {
            const order = bank.cancel(pathname.split('/')[3]);
            audit.log({ type: 'payment_cancelled', actor: 'user', ...orderFacts(order), result: 'not_sent' });
            send(response, 200, order);
        } else if (request.method === 'POST' && /^\/api\/orders\/[a-z0-9_-]+\/(confirm|approve|sms|challenge)$/i.test(pathname)) {
            const [, , , id, action] = pathname.split('/');
            const body = await input(request) ?? {};
            if (typeof body.accountId !== 'string') throw new BankError('Не указан счёт поручения.');
            if (body.executeOn != null && !isDate(body.executeOn)) throw new BankError('Некорректная дата исполнения.');
            const executeOn = body.executeOn ?? null;
            const data = financeAgent.snapshot(bank, body.accountId);
            const order = data.orders.find((entry) => entry.id === id);
            if (!order) throw new BankError('Платёжное поручение не найдено.', 404);
            const scheduledOn = autopay.scheduledOrders(body.accountId).get(id);
            if (scheduledOn) throw new BankError(`Платёж уже запланирован на ${scheduledOn}. Отмените автоплатёж, чтобы изменить его.`, 409);
            if (action === 'challenge') {
                const result = confirmations.challenge(order, executeOn);
                audit.log({ type: 'confirmation_requested', method: 'signature', execute_on: executeOn, ...orderFacts(order) });
                send(response, 200, result);
                return;
            }
            if (action === 'sms') {
                const result = confirmations.sms(order, executeOn);
                audit.log({ type: 'confirmation_requested', method: 'sms', execute_on: executeOn, ...orderFacts(order) });
                send(response, 200, result);
                return;
            }
            const proof = { method: body.method ?? null, device_id: body.method === 'signature' ? body.deviceId ?? null : null, execute_on: executeOn };
            try {
                if (action === 'approve') {
                    // An autopayment is approved now, with the same SMS code or signature, for its date.
                    if (!executeOn || typeof body.itemId !== 'string') throw new BankError('Не указан платёж и дата исполнения.');
                    tariffs.checkAutopay(autopay.approvedCount(body.itemId));
                    confirmations.check(order, body, executeOn);
                } else {
                    // Money moves only with a one-time SMS code or a signature from a bound device.
                    confirmations.check(order, body);
                }
            } catch (error) {
                audit.log({ type: 'confirmation_rejected', ...proof, ...orderFacts(order), reason: error.message, result: 'not_sent' });
                throw error;
            }
            audit.log({ type: 'payment_confirmed', actor: 'user', ...proof, ...orderFacts(order) });
            if (action === 'approve') {
                const result = autopay.approve(data, plans.list(body.accountId), body.itemId, order, executeOn);
                audit.log({ type: 'autopay_scheduled', ...orderFacts(order), execute_on: executeOn });
                send(response, 200, result);
            } else {
                send(response, 200, executeOrder(order, body.method));
            }
        } else if (request.method === 'POST' && pathname === '/api/devices/register') {
            send(response, 200, confirmations.registerDevice(await input(request) ?? {}));
        } else if (request.method === 'POST' && pathname === '/api/devices/verify') {
            send(response, 200, confirmations.verifyDevice(await input(request) ?? {}));
        } else if (request.method === 'GET' && /^\/api\/devices\/[a-z0-9-]+$/i.test(pathname)) {
            send(response, 200, confirmations.deviceStatus(pathname.split('/')[3]));
        } else if (pathname.startsWith('/bank/v1/')) {
            const body = request.method === 'POST' ? await input(request) : null;
            // The mock bank API over HTTP serves one client at a time: ?client=co_… (or the organisers' numeric id), the first one by default.
            const asked = url.searchParams.get('client');
            const scope = bank.forCompany(asked ? (/^\d+$/.test(asked) ? `co_${asked}` : asked) : bank.clients()[0].id);
            const result = apiOf(scope).handle(request.method, pathname.slice('/bank/v1'.length), url.searchParams, body);
            send(response, result.status, result.body);
        } else if (request.method === 'GET' && pathname === '/favicon.ico') {
            send(response, 204, '', 'image/x-icon');
        } else {
            send(response, 404, { error: 'Страница не найдена.' });
        }
    } catch (error) {
        if (!error.status) {
            // An unexpected failure: the user gets a short number to quote, the details stay in the log and the audit trail.
            const errorId = randomUUID().slice(0, 8).toUpperCase();
            console.error(`[Ошибка ${errorId}]`, error);
            audit.log({ type: 'server_error', error_id: errorId, path: request.url?.split('?')[0], reason: error.message });
            send(response, 500, { error: `Не удалось выполнить запрос. Номер ошибки: ${errorId}.`, code: 'INTERNAL', error_id: errorId });
            return;
        }
        send(response, error.status, { error: error.message, ...(error instanceof BankError && error.code && { code: error.code }) });
    }
});

keepLocalModelWarm();

server.listen(port, lan || publicUrl ? '0.0.0.0' : '127.0.0.1', () => {
    if (publicUrl) {
        console.log(`ФинПилот · Public: ${publicUrl.origin}`);
        return;
    }
    console.log(`ФинПилот · Local: http://127.0.0.1:${port}`);
    if (!lan) return;
    for (const address of Object.values(networkInterfaces()).flat()) {
        if (address.family === 'IPv4' && !address.internal) console.log(`ФинПилот · Network: http://${address.address}:${port}`);
    }
});
