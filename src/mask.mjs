// Masking of a client's message before it goes to the intent model — any model, the local Qwen included:
// the model only decides what kind of question it is, so names, personal data, numbers and requisites are not needed there.

const legalForm = '(?:ООО|ОАО|ЗАО|ОДО|СООО|ИООО|ЧУП|ЧТУП|УП|АО|ИП)';
// JavaScript's \b only knows Latin letters, so word edges are spelled out for Cyrillic.
const start = '(?<![\\p{L}\\d])';
const end = '(?![\\p{L}\\d])';
// A replaced piece while masking: U+E000, one character for its index, U+E001. No rule sees letters or digits in it.
const marker = '\uE000[\uE100-\uEFFF]\uE001';
const markers = new RegExp(marker, 'gu');
const rule = (label, source, flags = 'gu') => [label, new RegExp(source.replaceAll('<', start).replaceAll('>', end), flags)];
const word = '\\p{Lu}\\p{Ll}+';
// A patronymic in any case: Сергеевич, Сергеевичу, Сергеевна, Ильинична.
const patronymic = '\\p{Lu}\\p{Ll}+(?:вич|вн|ичн)\\p{Ll}{0,3}';
// A surname by its ending and then a case ending: Иванов, Иванову, Петрова, Сидорский, Кузнецкая, Сидоренко, Ковальчук.
// Only case endings may follow, so "Переведи" is not a surname.
const surnameEnd = '(?:ов|ев|ёв|ин|ын|ск|цк|енко|ук|юк|чик|вич)(?:а|у|ым|ом|е|ой|ы|ых|им|ий|ая|ую|ого|ому)?';
const surname = `\\p{Lu}\\p{Ll}+${surnameEnd}`;
// A first name in any case, typed in lower case too: "переведи кате", "Анне Смирновой", "ивану".
// Names that are also common words (Вера, Роман, Света) are left out.
const firstNames = ('Александр Алексей Андрей Антон Артём Артем Борис Вадим Валерий Василий Виктор Виталий Владимир Владислав Вячеслав '
    + 'Георгий Глеб Григорий Даниил Денис Дмитрий Евгений Егор Иван Игорь Илья Кирилл Константин Леонид Максим Михаил Никита Николай '
    + 'Олег Павел Павл Пётр Петр Руслан Святослав Семён Семен Станислав Степан Тимофей Тимур Фёдор Федор Юрий Ярослав '
    + 'Саша Дима Миша Паша Лёша Леша Вова Коля Женя Серёжа Сережа Алина Алла Анастасия Анна Валентина Валерия Вероника Виктория Галина '
    + 'Дарья Даша Евгения Екатерина Катя Елена Лена Елизавета Ирина Карина Кристина Ксения Лариса Людмила Маргарита Марина Мария Маша '
    + 'Наталья Наташа Настя Нина Оксана Ольга Полина Светлана Софья София Таня Татьяна Тамара Ульяна Юлия Яна').split(' ');
const firstName = `(?:${firstNames.map((name) => /[ая]$/u.test(name) ? `${name.slice(0, -1)}(?:а|я|ы|и|е|у|ю|ой|ей|ою|ею)`
    : /[йь]$/u.test(name) ? `${name.slice(0, -1)}(?:й|ь|я|ю|ем|е)` : `${name}(?:а|у|ом|ем|ём|е|ы)?`).join('|')})`;
const anySurname = `\\p{L}+${surnameEnd}`;
// The verbs of a payment: the word next to one of them is who gets the money.
const paymentVerb = '(?:переведи|отправь|оплати|заплати|скинь|кинь|закинь|перечисли)(?:те)?';
// Personal data first, before the names of the client and its counterparties: a person is masked as a person.
const personal = [
    rule('[КАРТА]', '<\\d{4}(?:[\\s-]?\\d{4}){3}>'),
    // The identification number of a Belarusian passport: 3010190A001PB1.
    rule('[ЛИЧНЫЙ НОМЕР]', '<\\d{7}[A-Z]\\d{3}[A-Z]{2}\\d>', 'giu'),
    rule('[ПАСПОРТ]', '<[A-Z]{2}\\s?\\d{7}>', 'gu'),
    // An address: «ул. Лесная 41, офис 5», «Минская ул. 3, кв. 12», «пр-т Независимости 4».
    // The street word needs a dot or a space after it and then a name or a number, so "Переведи" or "платёж" stay as they are.
    rule('[АДРЕС]', `(?:${word}\\s+)?<(?:[Уу]л|[Уу]лица|[Пп]р-т|[Пп]роспект|[Пп]ер|[Пп]ереулок|[Бб]-р|[Бб]ульвар|[Пп]л|[Пп]лощадь|[Шш]оссе|[Тт]ракт)`
        + `(?:\\.\\s*|\\s+)(?:${word}(?:\\s+\\d+\\p{L}?>)?|\\d+\\p{L}?>)`
        + '(?:[\\s,]+(?:(?:д|дом|кв|квартира|оф|офис|пом|корп)\\.?\\s*)?\\d+\\p{L}?>)*'),
    // A full name with the patronymic: "Васин Анатолий Константинович", "Ивану Петровичу".
    // A word in front is a first name unless it ends like a command: "Переведи Лукашевичу Сергею", "Покажи Основной счёт" keep their verbs.
    rule('[ФИО]', `<(?:(?:${surname}|${firstName})\\s+)?(?:${surname}|${firstName}|(?!\\p{L}+[иь]\\s)${word})\\s+${patronymic}>`, 'gu'),
    rule('[ФИО]', `<${firstName}\\s+${anySurname}>|<${anySurname}\\s+${firstName}>`, 'giu'),
    rule('[ФИО]', `<${firstName}\\s+${word}>`),
    rule('[ФИО]', `<${firstName}>`, 'giu'),
    rule('[ФИО]', `<${word}\\s+\\p{Lu}\\.\\s?(?:\\p{Lu}\\.)?|<\\p{Lu}\\.\\s?(?:\\p{Lu}\\.\\s?)?${word}>`),
    rule('[ФИО]', `<${surname}\\s+${word}>`),
    // A capitalised surname alone inside a sentence: "Переведи Козлову 200 руб".
    ['[ФИО]', new RegExp(`(?<=[\\p{L},]\\s+)${surname}${end}`, 'gu')],
    // A surname in any case next to a payment verb: "переведи козлову", "Козлову переведи".
    ['[ФИО]', new RegExp(`(?<=${start}${paymentVerb}\\s+)${anySurname}${end}|^${anySurname}(?=\\s+${paymentVerb}${end})`, 'giu')],
];
const rules = [
    // Account numbers: Belarusian IBAN, with or without spaces.
    rule('[СЧЁТ]', '<BY\\s?\\d{2}(?:\\s?[A-Z0-9]{4}){6}>', 'giu'),
    rule('[EMAIL]', '[\\w.+-]+@[\\w-]+(?:\\.[\\w-]+)+'),
    rule('[ТЕЛЕФОН]', '(?:\\+375|<80)[\\s(-]*\\d{2}[\\s)-]*\\d{3}[\\s-]*\\d{2}[\\s-]*\\d{2}>'),
    // Company with its legal form: ООО «Ромашка», ИП Иванов.
    rule('[КОНТРАГЕНТ]', `<${legalForm}\\s*(?:${marker}|[«"][^»"]{1,60}[»"]|\\p{Lu}[\\p{L}-]*(?:\\s+\\p{Lu}[\\p{L}-]*)?)`),
    rule('[КОНТРАГЕНТ]', '[«"][^»"]{1,60}[»"]'),
    rule('[УНП]', '<\\d{9}>'),
    // Document numbers: RENT-10, INV-2024-05, № 123.
    rule('[ДОКУМЕНТ]', '<[A-ZА-ЯЁ]{2,}[-_]?\\d[\\p{L}\\d-]*|№\\s*[\\p{L}\\d-]+', 'giu'),
    rule('[СУММА]', '\\d[\\d\\s]*(?:[.,]\\d+)?\\s*(?:BYN|бел\\.?\\s*руб\\p{L}*|руб\\p{L}*|р\\.)', 'giu'),
    rule('[ЧИСЛО]', '\\d[\\d.,]*'),
];

// Words in names that say what kind of payee it is rather than who: "Зарплатный проект", "Условный налоговый получатель".
const generic = new Set(['проект', 'получатель', 'условный', 'налоговый', 'зарплатный', 'компания', 'группа', 'сервис']);

// A name is recognised by the beginnings of its words of five letters and more,
// so "Ромашке" and "Ромашкой" match the counterparty "ООО «Ромашка»".
// Shorter beginnings catch ordinary words: "Транс" would hide "транзакции".
function stems(name) {
    return name.replace(new RegExp(`^${legalForm}\\s+`, 'u'), '').replace(/[«»"]/gu, ' ')
        .split(/[^\p{L}]+/u).map((word) => word.toLowerCase()).filter((word) => word.length >= 5 && !generic.has(word))
        .map((word) => word.slice(0, Math.max(5, word.length - 2)));
}

const legalWord = new RegExp(`^${legalForm}$`, 'u');

// The words of the personal data in a whole message, found before it is split into commands and lower-cased:
// "ул. Лесная 41" split at the dot is "ул" and "лесная 41", which no rule recognises on its own.
export function personalWords(text) {
    const words = new Map();
    for (const [label, pattern] of personal) {
        for (const [match] of String(text ?? '').matchAll(pattern)) {
            for (const [token] of match.matchAll(/[\p{L}\d]+/gu)) {
                if (token.length >= 3 || /^\d{2,}$/u.test(token)) words.set(token.toLowerCase().replaceAll('ё', 'е'), label);
            }
        }
    }
    return words;
}

// names: the client's company and counterparty names, whose mentions are masked even without a legal form.
// sensitive: personalWords() of the whole message the text came from.
// Returns text with plain labels ([ФИО], for logs and tests), tagged with numbered ones ([ФИО_1], what a model gets)
// and values: what each numbered label stands for, so restore() can put the data back into the model's answer on the server.
export function maskText(text, names = [], sensitive = new Map()) {
    const found = [];
    const restoreMarkers = (piece) => piece.replace(markers, (item) => found[item.charCodeAt(1) - 0xE100].original);
    const hide = (label, original) => {
        found.push({ label, original: restoreMarkers(original) });
        return `\uE000${String.fromCharCode(0xE100 + found.length - 1)}\uE001`;
    };
    const labelOf = (item) => found[item.charCodeAt(1) - 0xE100].label;
    const known = [...new Set(names.filter(Boolean).flatMap(stems))];
    let result = String(text ?? '');
    for (const [label, pattern] of personal) result = result.replace(pattern, (match) => hide(label, match));
    if (sensitive.size) {
        result = result.replace(/[\p{L}\d]+/gu, (token) => {
            const label = sensitive.get(token.toLowerCase().replaceAll('ё', 'е'));
            return label ? hide(label, token) : token;
        });
    }
    // A one-word name of four to six letters is hidden in any case form: "заплати астре", "бете", "альфе".
    const single = names.filter(Boolean).map((name) => name.replace(new RegExp(`^${legalForm}\\s+`, 'u'), '').replace(/[«»"]/gu, '').trim())
        .filter((name) => /^\p{L}{4,6}$/u.test(name)).map((name) => name.toLowerCase().replace(/[аяоеиы]$/u, ''));
    if (single.length) {
        const forms = new RegExp(`${start}(?:${[...new Set(single)].join('|')})(?:а|я|ы|и|е|у|ю|ой|ей|ою|о)?${end}`, 'giu');
        result = result.replace(forms, (word) => hide('[КОНТРАГЕНТ]', word));
    }
    result = result.replace(/\p{L}{5,}/gu, (word) => known.some((stem) => word.toLowerCase().startsWith(stem)) ? hide('[КОНТРАГЕНТ]', word) : word);
    // Short words of a name ("Демо" in "Демо Транс") are too common to hide alone, but next to the rest of the name they are part of it.
    const short = new Set(names.filter(Boolean).flatMap((name) => name.replace(/[«»"]/gu, ' ').split(/[^\p{L}]+/u))
        .filter((word) => word.length >= 2 && word.length < 5 && !legalWord.test(word)).map((word) => word.toLowerCase()));
    const gap = '[\\s\\-‐‑–—]+';
    const nextToName = new RegExp(`(\\p{L}+)(${gap})(${marker})|(${marker})(${gap})(\\p{L}+)`, 'gu');
    for (let changed = true; changed && short.size;) {
        const next = result.replace(nextToName, (match, before, gapBefore, name, nameFirst, gapAfter, after) => {
            if (before !== undefined) return short.has(before.toLowerCase()) && labelOf(name) === '[КОНТРАГЕНТ]' ? `${hide('[КОНТРАГЕНТ]', before)}${gapBefore}${name}` : match;
            return short.has(after.toLowerCase()) && labelOf(nameFirst) === '[КОНТРАГЕНТ]' ? `${nameFirst}${gapAfter}${hide('[КОНТРАГЕНТ]', after)}` : match;
        });
        changed = next !== result;
        result = next;
    }
    // After a payment verb, a capitalised word that is not a company already hidden is a person, with a name off the list too:
    // "Переведи Ангелине 100 руб".
    result = result.replace(new RegExp(`(?<=${start}${paymentVerb}\\s+)(?!${legalForm}${end})\\p{Lu}\\p{Ll}+${end}`, 'giu'),
        (match) => /^\p{Lu}/u.test(match) ? hide('[ФИО]', match) : match);
    for (const [label, pattern] of rules) result = result.replace(pattern, (match) => hide(label, match));
    // Pieces of one name or one address next to each other read as one: "[КОНТРАГЕНТ] [КОНТРАГЕНТ]" from a two-word name.
    const mergeable = ['[КОНТРАГЕНТ]', '[ФИО]', '[АДРЕС]'];
    result = result.replace(new RegExp(`${marker}(?:[\\s\\-‐‑–—.,]+${marker})+`, 'gu'), (run) => {
        // The run alternates markers and separators; neighbours of the same mergeable kind become one piece.
        const parts = run.split(new RegExp(`(${marker})`, 'u')).filter(Boolean);
        const out = [];
        for (const part of parts) {
            const previous = out.at(-2);
            if (part.startsWith('') && previous?.startsWith('') && labelOf(previous) === labelOf(part) && mergeable.includes(labelOf(part))) {
                out.splice(-2, 2, hide(labelOf(part), `${previous}${out.at(-1)}${part}`));
            } else out.push(part);
        }
        return out.join('');
    });
    const counts = {};
    const values = new Map();
    const tagged = result.replace(markers, (item) => {
        const { label, original } = found[item.charCodeAt(1) - 0xE100];
        const name = label.slice(1, -1);
        counts[name] = (counts[name] ?? 0) + 1;
        const tag = `[${name}_${counts[name]}]`;
        values.set(tag, original);
        return tag;
    });
    return { text: tagged.replace(/\[([^\]]+?)_\d+\]/gu, '[$1]'), tagged, values, masked: values.size };
}

// Puts the data back into a model's answer: [СУММА_1] → the amount it replaced. Runs on the server, after the model.
export function restore(text, values) {
    return String(text ?? '').replace(/\[[^\][]+?_\d+\]/gu, (tag) => values.get(tag) ?? tag);
}
