import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { BankError } from './bank.mjs';

// What each plan includes. null means no limit.
// weekly_requests — messages to the assistant per week; voice_seconds — voice recordings per week;
// autopay — autopayments approved at the same time; what_if — depth of the "что если" forecast (null: not included);
// search_days — how far back the assistant searches the statement; multi_actions — actions in one message;
// reports — statement export. Paid plans use monthly prices in BYN minor units.
// Start is a free trial: trial_days after it begins, and only once. After that every action waits for a paid plan.
export const plans = [
    { id: 'start', name: 'Start', free: true, trial_days: 7, price_minor: null, weekly_requests: 15, accounts: 1, voice_seconds: 180,
        autopay: 3, what_if: null, search_days: 30, multi_actions: 1, reports: false },
    { id: 'standard', name: 'Standard', free: false, price_minor: 2400, weekly_requests: 300, accounts: 2, voice_seconds: null,
        autopay: 5, what_if: 'basic', search_days: 90, multi_actions: 2, reports: false },
    { id: 'pro', name: 'Pro', free: false, price_minor: 4200, weekly_requests: 750, accounts: 4, voice_seconds: null,
        autopay: 7, what_if: 'extended', search_days: 365, multi_actions: 4, reports: true },
    { id: 'max', name: 'Max', free: false, price_minor: 6500, weekly_requests: 1250, accounts: null, voice_seconds: null,
        autopay: null, what_if: 'full', search_days: null, multi_actions: 8, reports: true },
];
export const whatIfLevels = { basic: 1, extended: 2, full: 3 };
// The free plan for new clients is Start, but the demo bank starts on Max so a demo is never cut short by a limit.
// FINPILOT_PLAN=start shows the free plan from the first launch; a plan chosen in the app is kept in plan.json.
const defaultPlan = plans.some(({ id }) => id === process.env.FINPILOT_PLAN?.trim()) ? process.env.FINPILOT_PLAN.trim() : 'max';
const dayMs = 86_400_000;
const byId = (id) => plans.find((plan) => plan.id === id);
const within = (limit, value) => limit === null || value < limit;

// The cheapest plan above this one that passes the test, to suggest when a limit is reached.
export function upgradeFor(plan, test) {
    return plans.slice(plans.findIndex(({ id }) => id === plan.id) + 1).find(test) ?? null;
}

// A refusal the app shows with a way to the plans screen.
export function planLimit(message) {
    return Object.assign(new BankError(message, 403), { code: 'PLAN_LIMIT' });
}

// Weeks run Monday to Sunday on the demo bank's business date, so moving the demo clock a week ahead renews the limit.
function weekOf(date) {
    const day = new Date(`${date}T00:00:00Z`);
    const monday = new Date(day.getTime() - ((day.getUTCDay() + 6) % 7) * dayMs);
    return { start: monday.toISOString().slice(0, 10), resets_on: new Date(monday.getTime() + 7 * dayMs).toISOString().slice(0, 10) };
}

const dateText = (date) => date.split('-').reverse().join('.');
const addDays = (date, days) => new Date(Date.parse(`${date}T00:00:00Z`) + days * dayMs).toISOString().slice(0, 10);
const requestsText = (count) => {
    const tail = count % 10 === 1 && count % 100 !== 11 ? 'запрос'
        : [2, 3, 4].includes(count % 10) && ![12, 13, 14].includes(count % 100) ? 'запроса' : 'запросов';
    return `${count} ${tail}`;
};
// "до 1 счёта", "до 4 счетов", "счета без ограничений".
const upToAccounts = (count) => count === null ? 'счета без ограничений' : `до ${count} ${count === 1 ? 'счёта' : 'счетов'}`;
const minutes = (seconds) => `${Math.floor(seconds / 60)} мин ${String(seconds % 60).padStart(2, '0')} с`;

// The chosen plan and this week's usage, kept next to the bank database.
export function createPlans(file, bank) {
    function load() {
        try {
            if (existsSync(file)) return JSON.parse(readFileSync(file, 'utf8'));
        } catch {
            // A damaged file starts over on the default plan.
        }
        return { plan: defaultPlan, week: null, used: 0, voice_seconds: 0, trial_started: null };
    }
    function save(state) {
        mkdirSync(dirname(file), { recursive: true });
        writeFileSync(file, JSON.stringify(state, null, 2));
    }
    // The stored usage belongs to the week it was counted in; a new week starts from zero.
    const realToday = () => new Date().toISOString().slice(0, 10);
    function current() {
        const state = load();
        const week = weekOf(bank.company.business_date);
        if (state.week !== week.start) Object.assign(state, { week: week.start, used: 0, voice_seconds: 0 });
        state.voice_seconds ??= 0;
        const plan = byId(state.plan) ?? byId(defaultPlan);
        // The trial runs on the real calendar, not the demo clock: moving the demo date does not end it. It is never reset.
        if (plan.trial_days && !state.trial_started) {
            state.trial_started = realToday();
            save(state);
        }
        return { state, week, plan };
    }
    // Where the trial stands: it ends trial_days after it began, by the real date.
    function trialOf(state, plan) {
        if (!state.trial_started) return { used: false, active: false, expired: false };
        const days = byId('start').trial_days;
        const endsOn = addDays(state.trial_started, days);
        const today = realToday();
        const onTrial = Boolean(plan.trial_days);
        const left = Math.max(0, Math.round((Date.parse(`${endsOn}T00:00:00Z`) - Date.parse(`${today}T00:00:00Z`)) / dayMs));
        return { used: true, started: state.trial_started, ends_on: endsOn, days_left: onTrial ? left : 0,
            active: onTrial && today < endsOn, expired: onTrial && today >= endsOn };
    }
    function trialEnded(trial) {
        return planLimit(`Пробный период Start закончился ${dateText(trial.ends_on)}. Чтобы продолжить работу с ФинПилотом, `
            + 'выберите платный тариф: Standard, Pro или Max.');
    }

    function status() {
        const { state, week, plan } = current();
        const accounts = bank.accountCount();
        return {
            plan, plans, trial: trialOf(state, plan), used: state.used, limit: plan.weekly_requests, remaining: Math.max(0, plan.weekly_requests - state.used),
            week_start: week.start, resets_on: week.resets_on, accounts: { count: accounts, limit: plan.accounts },
            voice: { used_seconds: state.voice_seconds, limit_seconds: plan.voice_seconds,
                remaining_seconds: plan.voice_seconds === null ? null : Math.max(0, plan.voice_seconds - state.voice_seconds) },
        };
    }

    return {
        status,
        plan: () => current().plan,
        choose(id) {
            const plan = byId(id);
            if (!plan) throw new BankError('Такого тарифа нет.', 404);
            const { state } = current();
            // The trial is given once: after it has begun, Start cannot be chosen again.
            if (plan.trial_days && state.trial_started && state.plan !== plan.id) {
                throw new BankError('Пробный период Start уже использован. Выберите платный тариф: Standard, Pro или Max.', 409);
            }
            save({ ...state, plan: plan.id });
            return status();
        },
        // Takes one request off this week's allowance, or explains the limit and which plan lifts it.
        // Throws once the trial is over: everything except reading, the plans screen and cancelling waits for a paid plan.
        checkActive() {
            const { state, plan } = current();
            const trial = trialOf(state, plan);
            if (trial.expired) throw trialEnded(trial);
        },
        spend() {
            const { state, week, plan } = current();
            const trial = trialOf(state, plan);
            if (trial.expired) return { allowed: false, plan, trial, next: byId('standard'), resets_on: null };
            if (state.used >= plan.weekly_requests) {
                const next = upgradeFor(plan, (entry) => entry.weekly_requests > plan.weekly_requests);
                return { allowed: false, plan, next, resets_on: week.resets_on };
            }
            save({ ...state, used: state.used + 1 });
            return { allowed: true };
        },
        limitReply({ plan, next, resets_on, trial }) {
            if (trial?.expired) {
                const reply = trialEnded(trial).message;
                return {
                    reply, limit: true,
                    card: {
                        title: 'Пробный период закончился', lead: reply,
                        rows: [
                            { label: 'Тариф', value: `${plan.name} · пробный` },
                            { label: 'Закончился', value: dateText(trial.ends_on), tone: 'negative' },
                        ],
                        choices: [{ label: 'Выбрать тариф', open: 'plans' }],
                    },
                };
            }
            const reply = `Лимит запросов на этой неделе исчерпан: на тарифе ${plan.name} доступно ${requestsText(plan.weekly_requests)} в неделю. `
                + `Новые запросы будут доступны с ${dateText(resets_on)}. `
                + (next ? `На тарифе ${next.name} — ${requestsText(next.weekly_requests)} в неделю и ${upToAccounts(next.accounts)}.`
                    : 'Это самый большой тариф: напишите в поддержку, если нужно больше.');
            return {
                reply, limit: true,
                card: {
                    title: 'Лимит запросов', lead: reply,
                    rows: [
                        { label: 'Тариф', value: plan.name },
                        { label: 'Использовано', value: `${plan.weekly_requests} из ${plan.weekly_requests}`, tone: 'negative' },
                        { label: 'Обновится', value: dateText(resets_on) },
                    ],
                    choices: [{ label: next ? `Перейти на ${next.name}` : 'Тарифы', open: 'plans' }],
                },
            };
        },
        // Opening an account is checked against the plan before the bank sees the request.
        checkNewAccount() {
            const { plan, accounts } = status();
            if (within(plan.accounts, accounts.count)) return;
            const next = upgradeFor(plan, (entry) => within(entry.accounts, accounts.count));
            throw planLimit(`На тарифе ${plan.name} можно держать ${upToAccounts(plan.accounts)}. `
                + (next ? `Чтобы открыть ещё один, перейдите на ${next.name}: ${upToAccounts(next.accounts)}.` : ''));
        },
        // Autopayments approved in advance and still waiting for their date.
        checkAutopay(approved) {
            const plan = current().plan;
            if (within(plan.autopay, approved)) return;
            const next = upgradeFor(plan, (entry) => within(entry.autopay, approved));
            throw planLimit(`На тарифе ${plan.name} можно заранее подтвердить до ${plan.autopay} автоплатежей, сейчас их ${approved}. `
                + `Дождитесь, пока какой-то пройдёт, отмените один или перейдите на ${next.name}`
                + `${next.autopay === null ? ': там без ограничений.' : `: до ${next.autopay}.`}`);
        },
        // Voice is limited by recorded time: a recording is accepted while some of the week's time is left.
        checkVoice() {
            const { state, week, plan } = current();
            if (plan.voice_seconds === null || state.voice_seconds < plan.voice_seconds) return;
            const next = upgradeFor(plan, (entry) => entry.voice_seconds === null);
            throw planLimit(`Голосовые запросы на этой неделе закончились: на тарифе ${plan.name} доступно ${minutes(plan.voice_seconds)} записи в неделю. `
                + `Новые будут с ${dateText(week.resets_on)}, а пока пишите текстом. На тарифе ${next.name} голос без ограничений.`);
        },
        spendVoice(seconds) {
            const { state } = current();
            save({ ...state, voice_seconds: state.voice_seconds + Math.max(1, Math.round(seconds)) });
        },
        checkReports() {
            const plan = current().plan;
            if (plan.reports) return;
            const next = upgradeFor(plan, (entry) => entry.reports);
            throw planLimit(`Выгрузка отчётов доступна на тарифах Pro и Max. Сейчас у вас ${plan.name}: перейдите на ${next.name}, чтобы выгрузить выписку.`);
        },
    };
}
