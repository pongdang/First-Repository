# 투자 예측노트

투자 판단을 기한과 기준이 있는 예측으로 남기고, 그날 실제 값과 맞춰 보는 claude.ai 아티팩트입니다. 빌드 과정이 없는 순수 HTML, CSS, JS입니다.

| 파일 | 맡은 일 |
|---|---|
| `core.js` | 판정, 통계, 시세 검증, 보유 종목 계산, 표와 백업 읽기. 화면을 모르는 순수 함수 |
| `store.js` | 저장. 주인(`owner`), 공유받은 사람(`private`), 저장 권한 없는 사람(`local`) |
| `ai.js` | Claude 호출. 메모 정리, 시세와 결과 값 찾기, 종목 화면 읽기, 돌아보기 |
| `app.js`, `app.css`, `index.html` | 화면 |

## 지키는 규칙

- 맞았는지는 `Core.judge`가 숫자로 정합니다. Claude는 값과 출처만 찾습니다.
- 웹에서 찾은 시세는 `Core.vetQuote`를 거칩니다. 30일이 넘었거나 출처가 없으면 버리고, 35% 넘게 다르면 사람에게 묻습니다.
- 시세 검색에는 종목 이름과 코드만 보냅니다. 수량과 금액은 보내지 않습니다.
- 사용자가 넣은 글과 웹에서 온 글은 `textContent`로만 그립니다.

## 데이터

- `notes/<id>`: `createdAt, dueAt, target, symbol, direction(up|down|flat), band, prob, reason, kill, base, log[], review, reflection`
- `portfolio/current`: 증권사에서 읽은 원본. 앱은 읽기만 합니다.
- `portfolio/manual`: 직접 넣거나 고친 종목. `portfolio/quotes`: 찾은 시세와 환율. `portfolio/history`: 수익률 점. `portfolio/settings`: 설정
- 공유받은 사람은 같은 모양으로 `data/users/<id>/book/` 아래에 저장됩니다.

## 테스트와 배포

```
node --test
```

배포할 파일은 `index.html app.css core.js store.js ai.js app.js`입니다. 아티팩트 권한 선언:

```json
{"db":{"rules":[{"path":"","read":"owner","write":"owner"},{"path":"data/users/{self}","read":"interact","write":"interact"}]},
 "user":{},"sample":{"webSearch":true,"images":true},"downloads":true,"dictation":{}}
```

개인 기록(보유 종목, 금액, 예측)은 이 저장소에 올리지 않습니다.
