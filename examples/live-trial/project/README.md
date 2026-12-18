# expense-export

Exports expense rows as CSV for spreadsheet import.

```js
import { toCsv } from './src/export.js';
toCsv([{ date: '2026-01-02', description: 'Coffee', amount: 3.5 }]);
// 'date,description,amount\n2026-01-02,Coffee,3.5\n'
```

Run the tests with `npm test`.
