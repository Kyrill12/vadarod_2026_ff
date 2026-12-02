# Набор mock-ответов

Ответы mock-API банка на каждый эндпоинт, успешные и с ошибками. Получены вызовом того же обработчика, что использует приложение. Длинные списки сокращены до трёх элементов; полные ответы — в `mock-responses.json`.

Данные — синтетический набор организаторов хакатона (`data/organizers`) с исправленными ошибками; поступления, счета к оплате, налог и ожидаемые поступления дополнены нами (идентификаторы `sup_…`, см. README). Суммы в белорусских рублях (BYN), дата снимка — 24.11.2026. Файл собран скриптом `scripts/build-materials.mjs`.

## Профиль клиента

`GET /bank/v1/profile` → **HTTP 200**

Ответ:

```json
{
  "id": "co_2000000030",
  "name": "ОАО НЕФТЕХИМ",
  "time_zone": "Europe/Minsk",
  "business_date": "2026-11-24"
}
```

## Счета

`GET /bank/v1/accounts` → **HTTP 200**

Ответ:

```json
{
  "items": [
    {
      "id": "acc_2000000030_1",
      "name": "Основной счёт ••0014",
      "number": "BY12BPSB30121962750139330014",
      "opening_date": "2026-10-01",
      "account_id": "acc_2000000030_1",
      "company_id": "co_2000000030",
      "currency": "BYN",
      "booked_balance_minor": 11845000,
      "held_minor": 0,
      "available_balance_minor": 11845000
    },
    {
      "id": "acc_2000000030_2",
      "name": "Счёт ••0022",
      "number": "BY97BPSB30121692710539330022",
      "opening_date": "2026-10-01",
      "account_id": "acc_2000000030_2",
      "company_id": "co_2000000030",
      "currency": "BYN",
      "booked_balance_minor": 8520700,
      "held_minor": 0,
      "available_balance_minor": 8520700
    },
    {
      "id": "acc_2000000030_3",
      "name": "Счёт ••0010",
      "number": "BY67BPSB30121862741144130010",
      "opening_date": "2026-10-01",
      "account_id": "acc_2000000030_3",
      "company_id": "co_2000000030",
      "currency": "BYN",
      "booked_balance_minor": 4980000,
      "held_minor": 0,
      "available_balance_minor": 4980000
    },
    "… ещё 1, полностью в mock-responses.json"
  ],
  "count": 4
}
```

## Остаток счёта

`GET /bank/v1/accounts/acc_2000000030_1/balance` → **HTTP 200**

Ответ:

```json
{
  "account_id": "acc_2000000030_1",
  "currency": "BYN",
  "as_of": "2026-11-24",
  "booked_minor": 11845000,
  "held_minor": 0,
  "available_minor": 11845000
}
```

## Выписка за ноябрь, только списания

`GET /bank/v1/accounts/acc_2000000030_1/transactions?from=2026-11-01&to=2026-11-30&direction=out` → **HTTP 200**

Ответ:

```json
{
  "items": [
    {
      "id": "txn_doc_20095208",
      "company_id": "co_2000000030",
      "account_id": "acc_2000000030_1",
      "counterparty_id": "cp_2000000030_cp009",
      "bank_reference": "IFT0000020095208",
      "occurred_at": "2026-11-19T08:12:44Z",
      "booked_at": "2026-11-19T08:15:02Z",
      "booking_date": "2026-11-19",
      "amount_minor": -980025,
      "status": "booked",
      "category": "supplies",
      "description": "Оплата по договору № 62 от 03.11.2026 за тару и упаковку",
      "document_ref": "2026128",
      "counterparty_name": "ООО Каппа"
    },
    {
      "id": "txn_doc_20095204",
      "company_id": "co_2000000030",
      "account_id": "acc_2000000030_1",
      "counterparty_id": "cp_2000000030_cp007",
      "bank_reference": "IFT0000020095204",
      "occurred_at": "2026-11-12T06:15:10Z",
      "booked_at": "2026-11-12T06:17:42Z",
      "booking_date": "2026-11-12",
      "amount_minor": -1450000,
      "status": "booked",
      "category": "supplies",
      "description": "Оплата по договору № 101 от 01.11.2026 за химреактивы",
      "document_ref": "2026124",
      "counterparty_name": "ООО АСТРА"
    }
  ],
  "count": 2,
  "filters": {
    "counterparty_id": null,
    "category": null,
    "exclude_category": null,
    "from": "2026-11-01",
    "to": "2026-11-30",
    "direction": "out",
    "status": null,
    "amount_minor": null,
    "min_amount_minor": null,
    "max_amount_minor": null,
    "document_ref": null
  },
  "source": "bank_transactions"
}
```

## Поиск по контрагенту

`GET /bank/v1/accounts/acc_2000000030_1/transactions?counterparty_id=cp_2000000030_cp007&direction=out` → **HTTP 200**

Ответ:

```json
{
  "items": [
    {
      "id": "txn_doc_20095204",
      "company_id": "co_2000000030",
      "account_id": "acc_2000000030_1",
      "counterparty_id": "cp_2000000030_cp007",
      "bank_reference": "IFT0000020095204",
      "occurred_at": "2026-11-12T06:15:10Z",
      "booked_at": "2026-11-12T06:17:42Z",
      "booking_date": "2026-11-12",
      "amount_minor": -1450000,
      "status": "booked",
      "category": "supplies",
      "description": "Оплата по договору № 101 от 01.11.2026 за химреактивы",
      "document_ref": "2026124",
      "counterparty_name": "ООО АСТРА"
    }
  ],
  "count": 1,
  "filters": {
    "counterparty_id": "cp_2000000030_cp007",
    "category": null,
    "exclude_category": null,
    "from": null,
    "to": null,
    "direction": "out",
    "status": null,
    "amount_minor": null,
    "min_amount_minor": null,
    "max_amount_minor": null,
    "document_ref": null
  },
  "source": "bank_transactions"
}
```

## Поиск по сумме

`GET /bank/v1/accounts/acc_2000000030_1/transactions?amount_minor=1450000` → **HTTP 200**

Ответ:

```json
{
  "items": [
    {
      "id": "txn_doc_20095204",
      "company_id": "co_2000000030",
      "account_id": "acc_2000000030_1",
      "counterparty_id": "cp_2000000030_cp007",
      "bank_reference": "IFT0000020095204",
      "occurred_at": "2026-11-12T06:15:10Z",
      "booked_at": "2026-11-12T06:17:42Z",
      "booking_date": "2026-11-12",
      "amount_minor": -1450000,
      "status": "booked",
      "category": "supplies",
      "description": "Оплата по договору № 101 от 01.11.2026 за химреактивы",
      "document_ref": "2026124",
      "counterparty_name": "ООО АСТРА"
    }
  ],
  "count": 1,
  "filters": {
    "counterparty_id": null,
    "category": null,
    "exclude_category": null,
    "from": null,
    "to": null,
    "direction": null,
    "status": null,
    "amount_minor": "1450000",
    "min_amount_minor": null,
    "max_amount_minor": null,
    "document_ref": null
  },
  "source": "bank_transactions"
}
```

## Поиск, который ничего не нашёл

`GET /bank/v1/accounts/acc_2000000030_1/transactions?amount_minor=100` → **HTTP 200**

Ответ:

```json
{
  "items": [],
  "count": 0,
  "filters": {
    "counterparty_id": null,
    "category": null,
    "exclude_category": null,
    "from": null,
    "to": null,
    "direction": null,
    "status": null,
    "amount_minor": "100",
    "min_amount_minor": null,
    "max_amount_minor": null,
    "document_ref": null
  },
  "source": "bank_transactions"
}
```

## Поиск по номеру документа

`GET /bank/v1/accounts/acc_2000000030_1/transactions?document_ref=2026124` → **HTTP 200**

Ответ:

```json
{
  "items": [
    {
      "id": "txn_doc_20095204",
      "company_id": "co_2000000030",
      "account_id": "acc_2000000030_1",
      "counterparty_id": "cp_2000000030_cp007",
      "bank_reference": "IFT0000020095204",
      "occurred_at": "2026-11-12T06:15:10Z",
      "booked_at": "2026-11-12T06:17:42Z",
      "booking_date": "2026-11-12",
      "amount_minor": -1450000,
      "status": "booked",
      "category": "supplies",
      "description": "Оплата по договору № 101 от 01.11.2026 за химреактивы",
      "document_ref": "2026124",
      "counterparty_name": "ООО АСТРА"
    }
  ],
  "count": 1,
  "filters": {
    "counterparty_id": null,
    "category": null,
    "exclude_category": null,
    "from": null,
    "to": null,
    "direction": null,
    "status": null,
    "amount_minor": null,
    "min_amount_minor": null,
    "max_amount_minor": null,
    "document_ref": "2026124"
  },
  "source": "bank_transactions"
}
```

## Карточка операции

`GET /bank/v1/accounts/acc_2000000030_1/transactions/txn_doc_20095204` → **HTTP 200**

Ответ:

```json
{
  "id": "txn_doc_20095204",
  "company_id": "co_2000000030",
  "account_id": "acc_2000000030_1",
  "counterparty_id": "cp_2000000030_cp007",
  "bank_reference": "IFT0000020095204",
  "occurred_at": "2026-11-12T06:15:10Z",
  "booked_at": "2026-11-12T06:17:42Z",
  "booking_date": "2026-11-12",
  "amount_minor": -1450000,
  "status": "booked",
  "category": "supplies",
  "description": "Оплата по договору № 101 от 01.11.2026 за химреактивы",
  "document_ref": "2026124",
  "counterparty_name": "ООО АСТРА",
  "counterparty_kind": "supplier",
  "counterparty_number": "BY96BPSB30121962750139390000",
  "account": {
    "id": "acc_2000000030_1",
    "name": "Основной счёт ••0014",
    "number": "BY12BPSB30121962750139330014"
  },
  "order": null,
  "bill": null,
  "receipt": null
}
```

## Счета к оплате

`GET /bank/v1/accounts/acc_2000000030_1/obligations` → **HTTP 200**

Ответ:

```json
{
  "items": [
    {
      "id": "sup_2000000030_bill_1",
      "company_id": "co_2000000030",
      "account_id": "acc_2000000030_1",
      "counterparty_id": "cp_2000000030_cp007",
      "document_ref": "INV-30-301",
      "category": "supplies",
      "amount_minor": 4146000,
      "settled_minor": 0,
      "created_date": "2026-11-24",
      "due_date": "2026-11-26",
      "status": "open",
      "counterparty_name": "ООО АСТРА"
    },
    {
      "id": "sup_2000000030_bill_2",
      "company_id": "co_2000000030",
      "account_id": "acc_2000000030_1",
      "counterparty_id": "cp_2000000030_cp008",
      "document_ref": "INV-30-302",
      "category": "logistics",
      "amount_minor": 2369000,
      "settled_minor": 0,
      "created_date": "2026-11-24",
      "due_date": "2026-11-28",
      "status": "open",
      "counterparty_name": "ООО Тета"
    },
    {
      "id": "sup_2000000030_bill_tax",
      "company_id": "co_2000000030",
      "account_id": "acc_2000000030_1",
      "counterparty_id": "sup_2000000030_tax",
      "document_ref": "TAX-30-11",
      "category": "tax",
      "amount_minor": 1421000,
      "settled_minor": 0,
      "created_date": "2026-11-24",
      "due_date": "2026-11-30",
      "status": "open",
      "counterparty_name": "Инспекция МНС по г. Минску"
    }
  ],
  "count": 3
}
```

## Ожидаемые поступления

`GET /bank/v1/accounts/acc_2000000030_1/receivables` → **HTTP 200**

Ответ:

```json
{
  "items": [
    {
      "id": "sup_2000000030_receipt",
      "company_id": "co_2000000030",
      "account_id": "acc_2000000030_1",
      "counterparty_id": "sup_2000000030_c2000000032",
      "document_ref": "RCV-30-7",
      "amount_minor": 2961000,
      "expected_date": "2026-11-27",
      "status": "expected",
      "booked_transaction_id": null,
      "counterparty_name": "РУП Минскэнерго"
    }
  ],
  "count": 1
}
```

## Платёжные поручения

`GET /bank/v1/accounts/acc_2000000030_1/payments` → **HTTP 200**

Ответ:

```json
{
  "items": [],
  "count": 0
}
```

## Справочник получателей

`GET /bank/v1/counterparties` → **HTTP 200**

Ответ:

```json
{
  "items": [
    {
      "id": "sup_2000000030_tax",
      "name": "Инспекция МНС по г. Минску",
      "kind": "government",
      "account_number": "BY12BPSB36020000002000000030"
    },
    {
      "id": "sup_2000000030_c2000000031",
      "name": "ОАО МотоДеталь",
      "kind": "customer",
      "account_number": "BY56BPSB30121961417139450010"
    },
    {
      "id": "cp_2000000030_cp007",
      "name": "ООО АСТРА",
      "kind": "supplier",
      "account_number": "BY96BPSB30121962750139390000"
    },
    "… ещё 15, полностью в mock-responses.json"
  ],
  "count": 18
}
```

## Получатель по номеру своего счёта

`POST /bank/v1/counterparties` → **HTTP 200**

Тело запроса:

```json
{
  "account_number": "BY97BPSB30121692710539330022"
}
```

Ответ:

```json
{
  "id": "cp_own_acc_2000000030_2",
  "name": "Свой счёт «Счёт ••0022»",
  "kind": "own",
  "account_number": "BY97BPSB30121692710539330022"
}
```

## Проверка рисков платежа

`POST /bank/v1/payments/check` → **HTTP 200**

Тело запроса:

```json
{
  "account_id": "acc_2000000030_1",
  "counterparty_id": "cp_2000000030_cp007",
  "amount_minor": 4146000,
  "obligation_id": "sup_2000000030_bill_1",
  "document_ref": "INV-30-301"
}
```

Ответ:

```json
{
  "blocked": false,
  "warnings": []
}
```

## Черновик платежа по счёту INV-30-301

`POST /bank/v1/payments` → **HTTP 201**

Тело запроса:

```json
{
  "account_id": "acc_2000000030_1",
  "counterparty_id": "cp_2000000030_cp007",
  "amount_minor": 4146000,
  "obligation_id": "sup_2000000030_bill_1",
  "document_ref": "INV-30-301"
}
```

Ответ:

```json
{
  "id": "order_b08febda-784e-48b8-8aa6-218bb1810950",
  "company_id": "co_2000000030",
  "account_id": "acc_2000000030_1",
  "counterparty_id": "cp_2000000030_cp007",
  "obligation_id": "sup_2000000030_bill_1",
  "document_ref": "INV-30-301",
  "amount_minor": 4146000,
  "created_at": "2026-12-02T19:08:20.606Z",
  "scheduled_date": null,
  "status": "draft",
  "idempotency_key": "order_b08febda-784e-48b8-8aa6-218bb1810950",
  "booked_transaction_id": null,
  "failure_code": null,
  "counterparty_name": "ООО АСТРА",
  "counterparty_kind": "supplier",
  "bank_details_ref": "organizers:CP-007",
  "blocked": false,
  "warnings": []
}
```

## Пакет черновиков

`POST /bank/v1/payments/batch` → **HTTP 201**

Тело запроса:

```json
{
  "account_id": "acc_2000000030_1",
  "payments": [
    {
      "account_id": "acc_2000000030_1",
      "counterparty_id": "cp_2000000030_cp010",
      "amount_minor": 500000
    },
    {
      "account_id": "acc_2000000030_1",
      "counterparty_id": "sup_2000000030_tax",
      "amount_minor": 300000
    }
  ]
}
```

Ответ:

```json
{
  "orders": [
    {
      "id": "order_9abab8d0-2341-4141-aeba-9c430ce9883c",
      "company_id": "co_2000000030",
      "account_id": "acc_2000000030_1",
      "counterparty_id": "cp_2000000030_cp010",
      "obligation_id": null,
      "document_ref": null,
      "amount_minor": 500000,
      "created_at": "2026-12-02T19:08:20.612Z",
      "scheduled_date": null,
      "status": "draft",
      "idempotency_key": "order_9abab8d0-2341-4141-aeba-9c430ce9883c",
      "booked_transaction_id": null,
      "failure_code": null,
      "counterparty_name": "ООО Омикрон",
      "counterparty_kind": "supplier",
      "bank_details_ref": "organizers:CP-010",
      "blocked": false,
      "warnings": [
        "Первый платёж этому получателю с выбранного счёта."
      ]
    },
    {
      "id": "order_efd64842-fa93-478b-87d6-3711588d9bc1",
      "company_id": "co_2000000030",
      "account_id": "acc_2000000030_1",
      "counterparty_id": "sup_2000000030_tax",
      "obligation_id": null,
      "document_ref": null,
      "amount_minor": 300000,
      "created_at": "2026-12-02T19:08:20.613Z",
      "scheduled_date": null,
      "status": "draft",
      "idempotency_key": "order_efd64842-fa93-478b-87d6-3711588d9bc1",
      "booked_transaction_id": null,
      "failure_code": null,
      "counterparty_name": "Инспекция МНС по г. Минску",
      "counterparty_kind": "government",
      "bank_details_ref": "organizers-supplement:tax",
      "blocked": false,
      "warnings": [
        "Первый платёж этому получателю с выбранного счёта."
      ]
    }
  ],
  "total": 800000,
  "remaining": 11045000
}
```

## Отмена черновика

`POST /bank/v1/payments/order_b08febda-784e-48b8-8aa6-218bb1810950/cancel` → **HTTP 200**

Ответ:

```json
{
  "id": "order_b08febda-784e-48b8-8aa6-218bb1810950",
  "company_id": "co_2000000030",
  "account_id": "acc_2000000030_1",
  "counterparty_id": "cp_2000000030_cp007",
  "obligation_id": "sup_2000000030_bill_1",
  "document_ref": "INV-30-301",
  "amount_minor": 4146000,
  "created_at": "2026-12-02T19:08:20.606Z",
  "scheduled_date": null,
  "status": "cancelled",
  "idempotency_key": "order_b08febda-784e-48b8-8aa6-218bb1810950",
  "booked_transaction_id": null,
  "failure_code": null,
  "counterparty_name": "ООО АСТРА",
  "counterparty_kind": "supplier",
  "bank_details_ref": "organizers:CP-007"
}
```

## Ошибка 400: отрицательная сумма

`POST /bank/v1/payments` → **HTTP 400**

Тело запроса:

```json
{
  "account_id": "acc_2000000030_1",
  "counterparty_id": "cp_2000000030_cp007",
  "amount_minor": -500000
}
```

Ответ:

```json
{
  "error": {
    "code": "VALIDATION_ERROR",
    "message": "amount_minor должен быть положительным целым числом копеек."
  }
}
```

## Ошибка 400: нет получателя

`POST /bank/v1/payments` → **HTTP 400**

Тело запроса:

```json
{
  "account_id": "acc_2000000030_1",
  "amount_minor": 500000
}
```

Ответ:

```json
{
  "error": {
    "code": "VALIDATION_ERROR",
    "message": "Не указан получатель counterparty_id."
  }
}
```

## Ошибка 400: неверная дата в фильтре

`GET /bank/v1/accounts/acc_2000000030_1/transactions?from=20.11.2026` → **HTTP 400**

Ответ:

```json
{
  "error": {
    "code": "VALIDATION_ERROR",
    "message": "Даты from и to задаются как ГГГГ-ММ-ДД."
  }
}
```

## Ошибка 403: исполнение без подтверждения клиента

`POST /bank/v1/payments/order_b08febda-784e-48b8-8aa6-218bb1810950/execute` → **HTTP 403**

Ответ:

```json
{
  "error": {
    "code": "FORBIDDEN",
    "message": "Платёж исполняется только после подтверждения клиента через /api/orders/{id}/confirm."
  }
}
```

## Ошибка 404: нет счёта

`GET /bank/v1/accounts/acc_missing/balance` → **HTTP 404**

Ответ:

```json
{
  "error": {
    "code": "NOT_FOUND",
    "message": "Счёт не найден."
  }
}
```

## Ошибка 404: получателя нет в справочнике

`POST /bank/v1/payments` → **HTTP 404**

Тело запроса:

```json
{
  "account_id": "acc_2000000030_1",
  "counterparty_id": "cp_unknown",
  "amount_minor": 500000
}
```

Ответ:

```json
{
  "error": {
    "code": "NOT_FOUND",
    "message": "У получателя нет платёжных реквизитов в справочнике."
  }
}
```

## Ошибка 409: документ уже оплачен

`POST /bank/v1/payments` → **HTTP 409**

Тело запроса:

```json
{
  "account_id": "acc_2000000030_1",
  "counterparty_id": "cp_2000000030_cp007",
  "amount_minor": 1450000,
  "document_ref": "2026124"
}
```

Ответ:

```json
{
  "error": {
    "code": "CONFLICT",
    "message": "В выписке уже есть списание по этому документу."
  }
}
```

## Ошибка 409: недостаточно средств

`POST /bank/v1/payments` → **HTTP 409**

Тело запроса:

```json
{
  "account_id": "acc_2000000030_1",
  "counterparty_id": "cp_2000000030_cp009",
  "amount_minor": 900000000
}
```

Ответ:

```json
{
  "error": {
    "code": "CONFLICT",
    "message": "Недостаточно доступных средств."
  }
}
```

## Ошибка 500: банк недоступен

`GET /bank/v1/accounts/acc_2000000030_1/balance` → **HTTP 500**

Ответ:

```json
{
  "error": {
    "code": "BANK_TEMPORARILY_UNAVAILABLE",
    "message": "Банковский сервис временно недоступен."
  }
}
```
