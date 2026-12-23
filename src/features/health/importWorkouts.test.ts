import { describe, expect, it } from 'vitest';
import { decodeCsv, dupKey, minuteFixes, parseDate, parseDistance, parseDuration, parseType, parseWorkoutsCsv, splitCsv, UNDONE, withoutDuplicates } from './importWorkouts';

describe('разбор ячеек', () => {
  it('даты: ISO, точки, Strava «Sep 10, 2026, 6:02:11 PM», русский месяц', () => {
    expect(parseDate('2026-09-10T18:02:11Z')).toBe('2026-09-10');
    expect(parseDate('10.09.2026')).toBe('2026-09-10');
    expect(parseDate('Sep 10, 2026, 6:02:11 PM')).toBe('2026-09-10');
    expect(parseDate('10 сен 2026')).toBe('2026-09-10');
    expect(parseDate('вчера')).toBeNull();
  });

  it('несуществующая дата не разбирается: 31 февраля, 31 июня, месяц/день/год с днём > 12', () => {
    // Такую дату форматирование бросает RangeError — и падал весь раздел.
    expect(parseDate('31.02.2026')).toBeNull();
    expect(parseDate('31.06.2026')).toBeNull();
    expect(parseDate('9/25/2026')).toBeNull();
    expect(parseDate('9/15/2026')).toBeNull();
    expect(parseDate('2026-13-01')).toBeNull();
    expect(parseDate('Feb 30, 2026')).toBeNull();
    expect(parseDate('29.02.2028')).toBe('2028-02-29');
  });

  it('отметка с Z или смещением — день по местному времени, без пояса — как написано', () => {
    const tz = process.env.TZ;
    process.env.TZ = 'Europe/Moscow';
    try {
      expect(parseDate('2026-09-10T22:30:00Z')).toBe('2026-09-11');
      expect(parseDate('2026-09-10T22:30:00.000Z')).toBe('2026-09-11');
      expect(parseDate('2026-09-10T23:30:00+03:00')).toBe('2026-09-10');
      expect(parseDate('2026-09-10 22:30:00')).toBe('2026-09-10');
    } finally {
      if (tz === undefined) delete process.env.TZ;
      else process.env.TZ = tz;
    }
  });

  it('длительность: секунды Strava, ч:мм:сс, мм:сс, минуты, часы', () => {
    expect(parseDuration('5400')).toBe(90);
    expect(parseDuration('1:30:00')).toBe(90);
    expect(parseDuration('45:30')).toBe(46);
    expect(parseDuration('45')).toBe(45);
    expect(parseDuration('45 мин')).toBe(45);
    expect(parseDuration('1.5 ч')).toBe(90);
    expect(parseDuration('')).toBeNull();
  });

  it('дистанция: км с точкой и запятой, метры, единицы', () => {
    expect(parseDistance('5.2')).toBe(5.2);
    expect(parseDistance('5,2')).toBe(5.2);
    expect(parseDistance('5200')).toBe(5.2);
    expect(parseDistance('5200 m')).toBe(5.2);
    expect(parseDistance('5.2 km')).toBe(5.2);
    expect(parseDistance('')).toBeNull();
  });

  it('вид по ключевым словам, неизвестное — «другое»', () => {
    expect(parseType('Run')).toBe('run');
    expect(parseType('Утренняя пробежка')).toBe('run');
    expect(parseType('Weight Training')).toBe('strength');
    expect(parseType('Ride')).toBe('bike');
    expect(parseType('Бокс на мешке')).toBe('boxing');
    expect(parseType('Kettlebell')).toBe('kettlebell');
    expect(parseType('Шахматы')).toBe('other');
    // Так виды называет Garmin Connect: «hike»/«bike» в них не входят подстрокой.
    expect(parseType('Hiking')).toBe('walk');
    expect(parseType('Mountain Biking')).toBe('bike');
  });

  it('файл в Windows-1251 (CSV русского Excel) читается, UTF-8 — как был', () => {
    // «Дата;Вид» в кодировке 1251: кириллица А–я лежит в 0xC0–0xFF.
    const cp1251 = Uint8Array.from([...'Дата;Вид'].map((c) => (c === ';' ? 0x3b : c.charCodeAt(0) - 0x350)));
    expect(decodeCsv(cp1251.buffer)).toBe('Дата;Вид');
    expect(decodeCsv(new TextEncoder().encode('Дата;Вид').buffer)).toBe('Дата;Вид');
  });
});

describe('CSV целиком', () => {
  it('Strava activities.csv: дата, вид, Moving Time в секундах, дистанция', () => {
    const csv = [
      'Activity ID,Activity Date,Activity Name,Activity Type,Elapsed Time,Distance,Moving Time',
      '1,"Sep 8, 2026, 7:01:00 AM","Morning Run",Run,2100,5.21,1920',
      '2,"Sep 10, 2026, 6:02:11 PM","Evening Workout",Weight Training,3300,,3300',
      '3,"Sep 11, 2026, 6:02:11 PM","Broken",Run,,,',
    ].join('\n');
    const r = parseWorkoutsCsv(csv);
    expect(r.skipped).toBe(1);
    expect(r.rows).toEqual([
      { date: '2026-09-08', type: 'run', minutes: 32, distanceKm: 5.21, note: 'Morning Run' },
      { date: '2026-09-10', type: 'strength', minutes: 55, distanceKm: null, note: 'Evening Workout' },
    ]);
  });

  it('Strava: Moving Time всегда в секундах — и у коротких записей', () => {
    const csv = [
      'Activity ID,Activity Date,Activity Name,Activity Type,Elapsed Time,Distance,Moving Time',
      '1,"Sep 8, 2026, 7:01:00 AM","Short",Run,250,0.6,240',
      '2,"Sep 9, 2026, 7:01:00 AM","Accidental",Run,40,0.02,35',
      '3,"Sep 10, 2026, 7:01:00 AM","Normal",Run,2100,5.21,1920',
    ].join('\n');
    expect(parseWorkoutsCsv(csv, '2026-11-15').rows.map((r) => [r.note, r.minutes])).toEqual([
      ['Short', 4],
      ['Accidental', 1],
      ['Normal', 32],
    ]);
  });

  it('строка с несуществующей датой или датой позже сегодня — в «не разобрано»', () => {
    const csv = 'Date,Type,Minutes\n2026-09-10,Run,25\n9/25/2026,Run,30\n31.06.2026,Run,20\n2026-09-18,Run,30\n';
    const r = parseWorkoutsCsv(csv, '2026-09-17');
    expect(r.rows.map((x) => x.date)).toEqual(['2026-09-10']);
    expect(r.skipped).toBe(3);
  });

  it('кавычка посреди ячейки — просто символ, а не начало кавычек до конца файла', () => {
    const csv = 'Date,Type,Minutes,Note\n2026-09-10,Run,30,5" shoes\n2026-09-11,Run,40,ok\n2026-09-12,Run,50,fine\n';
    const r = parseWorkoutsCsv(csv, '2026-11-15');
    expect(r.rows.map((x) => x.date)).toEqual(['2026-09-10', '2026-09-11', '2026-09-12']);
    expect(r.skipped).toBe(0);
    expect(splitCsv(csv)[1]).toEqual(['2026-09-10', 'Run', '30', '5" shoes']);
    // Пробел перед кавычками, как пишут руками, — по-прежнему кавычки.
    expect(splitCsv('a, "b, c",d')).toEqual([['a', ' b, c', 'd']]);
  });

  it('простая русская таблица с точкой с запятой и BOM', () => {
    const csv = '﻿Дата;Вид;Минуты;Км\n10.09.2026;Бег;30;5,2\n11.09.2026;Гири;25;\n';
    const r = parseWorkoutsCsv(csv);
    expect(r.rows.map((x) => [x.date, x.type, x.minutes, x.distanceKm])).toEqual([
      ['2026-09-10', 'run', 30, 5.2],
      ['2026-09-11', 'kettlebell', 25, null],
    ]);
  });

  // Поиск 23.12.2026, №1: своя таблица портила минуты молча.
  describe('«1:30» и колонка времени', () => {
    const TODAY = '2026-12-23';
    const table = (header: string, ...rows: string[]) => parseWorkoutsCsv([header, ...rows].join('\n'), TODAY);
    const min = (r: ReturnType<typeof parseWorkoutsCsv>) => r.rows.map((x) => x.minutes);

    it('Duration важнее Time: рядом с длительностью «Time» — время старта', () => {
      expect(min(table('Date,Time,Type,Duration', '2026-12-01,19:30,Run,45', '2026-12-03,07:15,Run,30'))).toEqual([45, 30]);
      expect(min(table('Дата;Время;Вид;Длительность', '01.12.2026;19:30;Бег;0:45'))).toEqual([45]);
      expect(min(table('Дата;Время;Вид;Продолжительность', '01.12.2026;19:30;Бег;45 мин'))).toEqual([45]);
    });

    it('часы:минуты — по «0:45» и по темпу', () => {
      expect(min(table('Дата;Вид;Длительность', '01.12.2026;Силовая;1:30', '02.12.2026;Бокс;0:45'))).toEqual([90, 45]);
      expect(min(table('Дата;Вид;Длительность;Км', '01.12.2026;Бег;1:30;15', '02.12.2026;Силовая;1:10;'))).toEqual([90, 70]);
      expect(min(table('Дата;Вид;Время;Км', '01.12.2026;Бег;1:30;15'))).toEqual([90]);
    });

    it('минуты:секунды — по «1:05:30», по первой части больше 12 и по темпу', () => {
      expect(min(table('Date,Type,Duration', '2026-12-01,Run,1:05:30', '2026-12-02,Run,5:30'))).toEqual([66, 6]);
      expect(min(table('Date,Type,Duration', '2026-12-01,Run,45:30', '2026-12-02,Run,5:30'))).toEqual([46, 6]);
      expect(min(table('Date,Type,Duration,Km', '2026-12-01,Run,5:30,1'))).toEqual([6]);
      expect(min(table('Date,Type,Time', '2026-12-01,Run,45:30', '2026-12-02,Run,19:30'))).toEqual([46, 20]);
      // Excel дописывает вписанному «45:30» секунды: это не 45 часов.
      expect(min(table('Дата;Вид;Длительность', '01.12.2026;Бег;45:30:00', '02.12.2026;Бег;5:30'))).toEqual([46, 6]);
    });

    it('признаков нет или они спорят — не угадывает, а спрашивает; выбор — на всю колонку', () => {
      const csv = 'Дата;Вид;Длительность\n01.12.2026;Силовая;1:00\n02.12.2026;Бокс;1:30\n';
      expect(parseWorkoutsCsv(csv, TODAY)).toEqual({ rows: [], skipped: 0, ask: { column: 'Длительность', sample: '1:30', start: false } });
      expect(min(parseWorkoutsCsv(csv, TODAY, 'hm'))).toEqual([60, 90]);
      expect(min(parseWorkoutsCsv(csv, TODAY, 'ms'))).toEqual([1, 2]);
      expect(table('Date,Type,Duration', '2026-12-01,Run,0:45', '2026-12-02,Run,1:05:30').ask).toBeDefined();
      // Строка, которой в записи не быть, вопроса не вызывает.
      expect(table('Date,Type,Duration', '2027-12-01,Run,1:30', '2026-12-02,Run,45').ask).toBeUndefined();
    });

    it('одна колонка «Время» без длительности: «19:30» может быть началом — спрашивает, даже если темп похож', () => {
      expect(table('Дата;Время;Вид;Км', '01.12.2026;19:30;Бег;5').ask).toEqual({ column: 'Время', sample: '19:30', start: true });
      // С секундами читать нечего — это время начала, а не 19 часов бега.
      expect(table('Дата;Время;Вид', '01.12.2026;19:30:00;Бег', '03.12.2026;07:15:00;Бег')).toEqual({ rows: [], skipped: 0 });
    });

    it('Garmin: «Time» — длительность чч:мм:сс, вопросов нет', () => {
      expect(min(table('Activity Type,Date,Title,Distance,Time', 'Running,2026-12-01 07:10:00,Бег,5.2,00:32:10', 'Cycling,2026-12-02 07:10:00,Вело,60.1,02:10:05'))).toEqual([32, 130]);
      // Все заезды от пяти часов — не время начала: оно уже в дате.
      expect(min(table('Activity Type,Date,Title,Distance,Time', 'Cycling,2026-12-01 07:10:00,Вело,150.2,05:12:33', 'Cycling,2026-12-02 08:00:00,Вело,190.1,06:40:00'))).toEqual([313, 400]);
      // Полночь в дате дописал Excel — «19:30:00» рядом всё ещё начало.
      expect(table('Дата;Время;Вид', '01.12.2026 0:00:00;19:30:00;Бег').rows).toEqual([]);
    });
  });

  // Прошлая версия читала те же файлы иначе, и ключ повтора не совпадал: в
  // журнале вставала вторая запись, а минуты первой так и оставались кривыми.
  describe('файл уже загружен прошлой версией', () => {
    const old = (minutes: number, p: object = {}) => ({
      id: `r${minutes}`, date: '2026-12-01', type: 'run' as const, minutes, distanceKm: null, source: 'import' as const, importKey: `2026-12-01|run|${minutes}|`, deletedAt: null, ...p,
    });
    const file = (header: string, ...rows: string[]) => parseWorkoutsCsv([header, ...rows].join('\n'), '2026-12-23', 'hm').rows;
    const HM = 'Дата;Вид;Длительность';

    it.each([
      ['«1:30» как полторы минуты', file(HM, '01.12.2026;Бег;1:30'), 2, 90],
      ['«0:45» как одна минута', file(HM, '01.12.2026;Бег;0:45'), 1, 45],
      ['Time вместо Duration', file('Date,Time,Type,Duration', '2026-12-01,19:30,Run,45'), 20, 45],
      ['«45:30:00» как 45 часов', file(HM, '01.12.2026;Бег;45:30:00'), 2730, 46],
    ])('%s: копии нет, минуты исправлены', (_, rows, was, now) => {
      const row = old(was);
      expect(rows.map((r) => r.minutes)).toEqual([now]);
      expect(withoutDuplicates(rows, [row])).toEqual([]);
      const [fix] = minuteFixes(rows, [row]);
      expect(fix).toEqual({ id: row.id, changes: { minutes: now, importKey: `2026-12-01|run|${now}|` }, was: { minutes: was, importKey: row.importKey } });
      // Следующий раз — просто «уже есть».
      const after = { ...row, ...fix.changes };
      expect([withoutDuplicates(rows, [after]), minuteFixes(rows, [after])]).toEqual([[], []]);
    });

    it('правленную руками, удалённую и ручную не трогает; отменённую загружает заново', () => {
      const rows = file(HM, '01.12.2026;Бег;1:30');
      for (const row of [old(2, { minutes: 80 }), old(2, { deletedAt: '2026-12-02T00:00:00.000Z' })])
        expect([withoutDuplicates(rows, [row]), minuteFixes(rows, [row])]).toEqual([[], []]);
      for (const row of [old(2, { importKey: undefined, source: 'manual' }), old(2, { importKey: `${UNDONE}2026-12-01|run|2|` })])
        expect([withoutDuplicates(rows, [row]), minuteFixes(rows, [row])]).toEqual([rows, []]);
      // Импорт до 15.11.2026 ключа не помнит — узнаём по полям.
      expect(minuteFixes(rows, [old(2, { importKey: undefined })])).toHaveLength(1);
    });

    it('две строки прошлая версия прочла одинаково и записала одну: исправлена первая, вторая — новая', () => {
      const rows = file(HM, '01.12.2026;Бег;1:30', '01.12.2026;Бег;2:10');
      expect(withoutDuplicates(rows, [old(2)]).map((r) => r.minutes)).toEqual([130]);
      expect(minuteFixes(rows, [old(2)]).map((f) => f.changes.minutes)).toEqual([90]);
    });

    it('своя строка файла важнее совпадения с прежним чтением чужой', () => {
      // 20 минут загружены нынешней версией, а «19:30» прошлая прочла бы как 20.
      const rows = file('Date,Time,Type,Duration', '2026-12-01,07:00,Run,20', '2026-12-01,19:30,Run,45');
      expect(withoutDuplicates(rows, [old(20)]).map((r) => r.minutes)).toEqual([45]);
      expect(minuteFixes(rows, [old(20)])).toEqual([]);
    });

    it('незнакомый вид лежал как «Другое»', () => {
      const rows = file(HM, '01.12.2026;Теннис;1:30');
      const row = old(2, { type: 'other', importKey: '2026-12-01|other|2|' });
      expect(withoutDuplicates(rows, [row])).toEqual([]);
      expect(minuteFixes(rows, [row])[0].changes).toEqual({ minutes: 90, importKey: '2026-12-01|custom:теннис|90|' });
    });
  });

  it('незнакомый вид — своим названием, а не безымянным «Другое» (поиск 23.12.2026, №9)', () => {
    const csv = 'Дата;Вид;Минуты;Км\n01.12.2026;Теннис;60;\n02.12.2026; Лыжи ;90;12,5\n03.12.2026;Другое;20;\n04.12.2026;Other;20;\n05.12.2026;;20;\n06.12.2026;Бег;30;5';
    expect(parseWorkoutsCsv(csv, '2026-12-23').rows).toEqual([
      { date: '2026-12-01', type: 'custom', customLabel: 'Теннис', minutes: 60, distanceKm: null, note: '' },
      { date: '2026-12-02', type: 'custom', customLabel: 'Лыжи', minutes: 90, distanceKm: 12.5, note: '' },
      { date: '2026-12-03', type: 'other', minutes: 20, distanceKm: null, note: '' },
      { date: '2026-12-04', type: 'other', minutes: 20, distanceKm: null, note: '' },
      { date: '2026-12-05', type: 'other', minutes: 20, distanceKm: null, note: '' },
      { date: '2026-12-06', type: 'run', minutes: 30, distanceKm: 5, note: '' },
    ]);
    // Колонки вида нет, есть название занятия — это заметка, а не новый вид.
    expect(parseWorkoutsCsv('Дата;Название;Минуты\n01.12.2026;С Петей на корте;60', '2026-12-23').rows).toEqual([
      { date: '2026-12-01', type: 'other', minutes: 60, distanceKm: null, note: 'С Петей на корте' },
    ]);
  });

  it('свои виды: разные в один день — обе записи; импортированное раньше «Другим» — уже есть', () => {
    const row = (customLabel: string) => ({ date: '2026-12-01', type: 'custom' as const, customLabel, minutes: 60, distanceKm: null, note: '' });
    expect(withoutDuplicates([row('Теннис'), row('Сквош'), row('теннис')], []).map((r) => r.customLabel)).toEqual(['Теннис', 'Сквош']);
    const before = { date: '2026-12-01', type: 'other' as const, minutes: 60, distanceKm: null, importKey: '2026-12-01|other|60|' };
    expect(withoutDuplicates([row('Теннис')], [before])).toEqual([]);
    const now = { date: '2026-12-01', type: 'custom' as const, customLabel: 'Теннис', minutes: 75, distanceKm: null, importKey: dupKey(row('Теннис')) };
    expect(withoutDuplicates([row('Теннис')], [now])).toEqual([]);
  });

  it('кавычки с запятыми внутри и без нужных колонок — не падает', () => {
    expect(splitCsv('a,"b, c",d\n1,"say ""hi""",3')).toEqual([
      ['a', 'b, c', 'd'],
      ['1', 'say "hi"', '3'],
    ]);
    expect(parseWorkoutsCsv('Foo,Bar\n1,2')).toEqual({ rows: [], skipped: 1 });
  });

  it('повторный импорт не плодит копии, но две пробежки одного дня разной длины — обе', () => {
    const rows = [
      { date: '2026-09-08', type: 'run' as const, minutes: 32, distanceKm: 5.2, note: '' },
      { date: '2026-09-08', type: 'run' as const, minutes: 32, distanceKm: 5.2, note: 'дубль в файле' },
      { date: '2026-09-08', type: 'run' as const, minutes: 32, distanceKm: 7.1, note: 'вечерняя' },
      { date: '2026-09-10', type: 'strength' as const, minutes: 55, distanceKm: null, note: '' },
    ];
    const existing = [{ date: '2026-09-10', type: 'strength' as const, minutes: 55, distanceKm: null }];
    expect(withoutDuplicates(rows, existing).map((r) => r.note)).toEqual(['', 'вечерняя']);
  });

  it('поправленная после импорта запись не возвращается из того же файла', () => {
    const row = { date: '2026-09-01', type: 'run' as const, minutes: 32, distanceKm: 5.21, note: 'Morning Run' };
    // Человек исправил минуты 32 → 40; ключ исходной строки остался в записи.
    const edited = { date: '2026-09-01', type: 'run' as const, minutes: 40, distanceKm: 5.21, importKey: '2026-09-01|run|32|5' };
    expect(withoutDuplicates([row], [edited])).toEqual([]);
    // А та же тренировка с новыми минутами из другого файла — тоже уже есть.
    expect(withoutDuplicates([{ ...row, minutes: 40 }], [edited])).toEqual([]);
  });

  it('отменённая «Вернуть» пачка не «уже есть», удалённая рукой запись — есть (аудит H14)', () => {
    const row = { date: '2026-09-01', type: 'run' as const, minutes: 32, distanceKm: 5.21, note: '' };
    const undone = { date: '2026-09-01', type: 'run' as const, minutes: 32, distanceKm: 5.21, importKey: `${UNDONE}2026-09-01|run|32|5` };
    expect(withoutDuplicates([row], [undone])).toEqual([row]);
    const deletedByHand = { ...undone, importKey: '2026-09-01|run|32|5' };
    expect(withoutDuplicates([row], [deletedByHand])).toEqual([]);
  });
});

describe('ключ дня', () => {
  it('день должен быть в календаре: 31 февраля и 25-й месяц — нет', async () => {
    const { isDateKey } = await import('../../lib/dates');
    expect(['2026-11-15', '2024-02-29', '2026-01-01', '2026-12-31'].map(isDateKey)).toEqual([true, true, true, true]);
    expect(['2026-02-31', '2026-02-29', '2026-25-09', '2026-00-10', '2026-11-00', '', '2026-1-5', '15.11.2026'].map(isDateKey)).toEqual(
      Array(8).fill(false),
    );
  });
});

