import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  applyColumnFiltersAndSort,
  countActiveColumnFilters,
  inferColumnFilterKind,
  parseNumericValue,
  parseTimeOfDayMinutes,
  type FilterableColumnDef,
} from './tableColumnFilterEngine';

interface SampleRow {
  seq: number;
  name: string;
  department: string;
  cgpa: string;
  date: string;
  time: string;
  phone: string;
}

const ROWS: SampleRow[] = [
  { seq: 1, name: 'Zainab Ali', department: 'Computer Science', cgpa: '3.85', date: '2026-05-12', time: '14:30', phone: '+92 343 3885835' },
  { seq: 2, name: 'Ayesha Khan', department: 'Electrical Engineering', cgpa: '3.40', date: '2026-05-10', time: '09:15', phone: '+92 300 1112233' },
  { seq: 3, name: 'Bilal Ahmad', department: 'Computer Science', cgpa: '3.92', date: '2026-05-15', time: '11:05', phone: '+92 312 5556677' },
  { seq: 4, name: 'Usman Tariq', department: 'Software Engineering', cgpa: '2.95', date: '2026-05-11', time: '16:45', phone: '+92 333 9998877' },
];

const COLUMNS: FilterableColumnDef<SampleRow>[] = [
  { id: 'seq', label: '#', kind: 'sequence', getValue: (r) => String(r.seq), getNumericValue: (r) => r.seq },
  { id: 'name', label: 'Name', kind: 'text', getValue: (r) => r.name },
  { id: 'department', label: 'Department', kind: 'department', getValue: (r) => r.department },
  { id: 'cgpa', label: 'CGPA', kind: 'number', getValue: (r) => r.cgpa },
  { id: 'date', label: 'Date', kind: 'date', getValue: (r) => r.date },
  { id: 'time', label: 'Time', kind: 'time', getValue: (r) => r.time },
  { id: 'phone', label: 'Phone', kind: 'phone', getValue: (r) => r.phone },
];

describe('tableColumnFilterEngine', () => {
  it('sorts alphabetically A-Z and Z-A on name column', () => {
    const asc = applyColumnFiltersAndSort(ROWS, COLUMNS, {}, { columnId: 'name', direction: 'asc' });
    assert.deepEqual(asc.map((r) => r.name), ['Ayesha Khan', 'Bilal Ahmad', 'Usman Tariq', 'Zainab Ali']);

    const desc = applyColumnFiltersAndSort(ROWS, COLUMNS, {}, { columnId: 'name', direction: 'desc' });
    assert.deepEqual(desc.map((r) => r.name), ['Zainab Ali', 'Usman Tariq', 'Bilal Ahmad', 'Ayesha Khan']);
  });

  it('sorts by sequence number descending and filters sequence range', () => {
    const res = applyColumnFiltersAndSort(
      ROWS,
      COLUMNS,
      { seq: { minNumber: '2', maxNumber: '3' } },
      { columnId: 'seq', direction: 'desc' }
    );
    assert.deepEqual(res.map((r) => r.seq), [3, 2]);
  });

  it('filters and sorts numeric values accurately', () => {
    const res = applyColumnFiltersAndSort(
      ROWS,
      COLUMNS,
      { cgpa: { minNumber: '3.4', maxNumber: '3.9' } },
      { columnId: 'cgpa', direction: 'desc' }
    );
    assert.deepEqual(res.map((r) => r.name), ['Zainab Ali', 'Ayesha Khan']);
    assert.equal(parseNumericValue('+92 343 3885835'), null);
    assert.equal(parseNumericValue('3rd'), 3);
  });

  it('filters by department multi-select and date/time ranges', () => {
    const byDept = applyColumnFiltersAndSort(
      ROWS,
      COLUMNS,
      { department: { selectedValues: ['Computer Science'] } },
      { columnId: 'date', direction: 'asc' }
    );
    assert.deepEqual(byDept.map((r) => r.name), ['Zainab Ali', 'Bilal Ahmad']);

    const byDateRange = applyColumnFiltersAndSort(
      ROWS,
      COLUMNS,
      { date: { dateFrom: '2026-05-11', dateTo: '2026-05-13' } },
      { columnId: 'date', direction: 'asc' }
    );
    assert.deepEqual(byDateRange.map((r) => r.name), ['Usman Tariq', 'Zainab Ali']);

    const byTimeRange = applyColumnFiltersAndSort(
      ROWS,
      COLUMNS,
      { time: { timeFrom: '09:00', timeTo: '12:00' } },
      { columnId: 'time', direction: 'asc' }
    );
    assert.deepEqual(byTimeRange.map((r) => r.name), ['Ayesha Khan', 'Bilal Ahmad']);
    assert.equal(parseTimeOfDayMinutes('2:30 PM'), 14 * 60 + 30);
  });

  it('infers column types and counts active filters accurately', () => {
    assert.equal(inferColumnFilterKind('text', 'Department Name'), 'department');
    assert.equal(inferColumnFilterKind('text', 'Phone Number'), 'phone');
    assert.equal(inferColumnFilterKind('text', 'Check-in Time'), 'time');
    assert.equal(inferColumnFilterKind('number', 'Marks'), 'number');
    assert.equal(
      countActiveColumnFilters({
        name: { query: 'khan' },
        cgpa: { minNumber: '' },
        department: { selectedValues: ['Computer Science'] },
      }),
      2
    );
  });
});
