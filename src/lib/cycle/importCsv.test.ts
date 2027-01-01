import { describe, expect, it } from 'vitest';
import { parseCsvLine, parseCycleCsv, parseDate, parseFlow } from './importCsv';

describe('разбор строки CSV', () => {
  it('поле с запятой внутри кавычек не разрывается', () => {
    // «Light, spotting» одной ячейкой — наивный split по запятой сдвинул бы
    // все колонки правее, и дата уехала бы в другое поле.
    expect(parseCsvLine('2026-01-01,"Light, spotting",ok', ',')).toEqual([
      '2026-01-01', 'Light, spotting', 'ok',
    ]);
  });

  it('удвоенные кавычки внутри поля', () => {
    expect(parseCsvLine('a,"он сказал ""да""",b', ',')).toEqual(['a', 'он сказал "да"', 'b']);
  });
});

describe('дата', () => {
  it('однозначные форматы разбираются', () => {
    expect(parseDate('2026-03-07')).toBe('2026-03-07');
    expect(parseDate('07.03.2026')).toBe('2026-03-07');
    expect(parseDate('2026/3/7')).toBe('2026-03-07');
  });

  it('неоднозначная 01/02/2026 НЕ разбирается', () => {
    // Это и 1 февраля, и 2 января. Угадать нельзя, а угадав неверно — сдвинуть
    // человеку половину истории на месяцы. Лучше честно не распознать.
    expect(parseDate('01/02/2026')).toBeNull();
  });

  it('мусор не превращается в дату', () => {
    expect(parseDate('')).toBeNull();
    expect(parseDate('позавчера')).toBeNull();
  });

  it('дня, которого нет в календаре, не бывает', () => {
    // «30 февраля» роняло предпросмотр и обрывало перенос на середине.
    for (const s of ['2026-02-30', '30.02.2026', '2026/2/30', '2026-13-01', '1.13.2026']) {
      expect(parseDate(s), s).toBeNull();
    }
    expect(parseDate('29.02.2028')).toBe('2028-02-29');
  });
});

describe('уровень выделений', () => {
  it('слова на двух языках', () => {
    expect(parseFlow('Light')).toBe('light');
    expect(parseFlow('обильные')).toBe('heavy');
    expect(parseFlow('Spotting')).toBe('spotting');
    expect(parseFlow('Умеренные выделения')).toBe('medium');
  });

  it('числовая шкала', () => {
    expect(parseFlow('0')).toBe('none');
    expect(parseFlow('1')).toBe('light');
    expect(parseFlow('3')).toBe('heavy');
  });

  it('отметка без уровня считается обычной менструацией', () => {
    // Потерять сам факт дня хуже, чем не угадать обильность: день — главное,
    // ради чего историю и переносят.
    expect(parseFlow('yes')).toBe('medium');
    expect(parseFlow('да')).toBe('medium');
  });

  it('«flow» — не «low», а «необильные» — не «обильные»', () => {
    // «low» искалось по вхождению и находилось в самом слове «flow»: «No flow»
    // и «Heavy flow» становились скудными, и 112 сухих дней — менструацией.
    expect(parseFlow('No flow')).toBe('none');
    expect(parseFlow('no')).toBe('none');
    expect(parseFlow('Не было')).toBe('none');
    expect(parseFlow('Low')).toBe('light');
    expect(parseFlow('Light flow')).toBe('light');
    expect(parseFlow('Medium flow')).toBe('medium');
    expect(parseFlow('Heavy flow')).toBe('heavy');
    expect(parseFlow('Необильные')).toBe('light');
    expect(parseFlow('Не обильные')).toBe('light');
  });

  it('температура и вес — не обильность', () => {
    for (const s of ['36.6', '62', '5', '-1', '1.5']) expect(parseFlow(s), s).toBeNull();
    expect(parseFlow('4')).toBe('heavy');
    expect(['0.0', '1.0', '2,0', '3.0'].map((s) => parseFlow(s))).toEqual(['none', 'light', 'medium', 'heavy']);
  });

  it('«нет» про другое — не «выделений нет»', () => {
    expect(parseFlow('No clots, heavy')).toBe('heavy');
    expect(parseFlow('Нет сгустков, обильные')).toBe('heavy');
    expect(parseFlow('No pain, medium flow')).toBe('medium');
    expect(parseFlow('No data')).toBeNull();
    expect(parseFlow('Нет выделений')).toBe('none');
    expect(parseFlow('HKCategoryValueMenstrualFlowNone')).toBe('none');
  });

  it('отрицание — отдельным словом, а не внутри другого', () => {
    expect(parseFlow('Крайне обильные')).toBe('heavy');
    expect(parseFlow('Среднеобильные')).toBe('medium');
    expect(parseFlow('Не очень обильные')).toBe('light');
    expect(parseFlow('Не сильные')).toBe('light');
  });

  it('выделения без уровня не теряют сам день', () => {
    for (const s of ['Flow', 'Has flow', 'Menstrual flow', 'Unspecified', 'HKCategoryValueMenstrualFlowUnspecified']) {
      expect(parseFlow(s), s).toBe('medium');
    }
  });

  it('пустое и непонятное — не уровень', () => {
    expect(parseFlow('')).toBeNull();
    expect(parseFlow('головная боль')).toBeNull();
  });
});

describe('разбор выгрузки целиком', () => {
  it('английский заголовок с запятой-разделителем', () => {
    const csv = ['date,flow,notes', '2026-01-01,Heavy,', '2026-01-02,Medium,', '2026-01-03,Light,'].join('\n');
    const r = parseCycleCsv(csv);
    expect(r.days).toHaveLength(3);
    expect(r.dateColumn).toBe('date');
    expect(r.flowColumn).toBe('flow');
    expect(r.from).toBe('2026-01-01');
    expect(r.to).toBe('2026-01-03');
  });

  it('русский заголовок с точкой с запятой', () => {
    // Европейская выгрузка: разделитель «;», а внутри полей встречаются
    // запятые. Разделитель определяется по числу колонок, а не угадыванием.
    const csv = ['Дата;Выделения;Симптомы', '01.02.2026;Обильные;спазмы, усталость', '02.02.2026;Умеренные;'].join('\n');
    const r = parseCycleCsv(csv);
    expect(r.days).toHaveLength(2);
    expect(r.days[0]).toEqual({ date: '2026-02-01', bleeding: 'heavy' });
  });

  it('без колонки выделений «нет» из чужой колонки не стирает менструацию', () => {
    const csv = ['date,pill,sex,level', '2026-03-01,false,no,Heavy', '2026-03-02,false,no,'].join('\n');
    const r = parseCycleCsv(csv);
    expect(r.days).toEqual([{ date: '2026-03-01', bleeding: 'heavy' }]);
    expect(r.skippedNoFlow).toBe(1);
  });

  it('без колонки выделений число и «да» из чужой колонки — не менструация', () => {
    // «Cycle day 2» и «Mood 3» читались как «умеренно» и «обильно», «Pill: yes» —
    // как менструация.
    const r = parseCycleCsv('Date,Cycle day,Mood,Pill\n2026-07-01,2,3,yes\n2026-07-02,3,1,да');
    expect(r.flowColumn).toBeNull();
    expect(r.days).toEqual([]);
    expect(r.skippedNoFlow).toBe(2);
    // В своей колонке и число, и «да» — по-прежнему отметка.
    expect(parseCycleCsv('Date,Flow\n2026-07-01,2\n2026-07-02,yes').days.map((d) => d.bleeding)).toEqual(['medium', 'medium']);
  });

  it('повторы по дате: побеждает последняя запись', () => {
    const csv = ['date,flow', '2026-01-01,Light', '2026-01-01,Heavy'].join('\n');
    const r = parseCycleCsv(csv);
    expect(r.days).toEqual([{ date: '2026-01-01', bleeding: 'heavy' }]);
  });

  it('нераспознанное считается и показывается, а не теряется молча', () => {
    const csv = ['date,flow', '2026-01-01,Light', 'позавчера,Heavy', '2026-01-03,головная боль'].join('\n');
    const r = parseCycleCsv(csv);
    expect(r.rows).toBe(3);
    expect(r.days).toHaveLength(1);
    expect(r.skippedNoDate).toBe(1);
    expect(r.skippedNoFlow).toBe(1);
  });

  it('несуществующий день пропущен как «без даты», остальные строки на месте', () => {
    const csv = ['date,flow', '2026-01-28,Light', '2026-02-30,Heavy', '2026-03-02,Light'].join('\n');
    const r = parseCycleCsv(csv);
    expect(r.days.map((d) => d.date)).toEqual(['2026-01-28', '2026-03-02']);
    expect(r.skippedNoDate).toBe(1);
  });

  it('будущие дни не переносятся и посчитаны отдельно', () => {
    // Отметка вперёд закрывает текущий цикл и сбивает прогноз — в календаре
    // раздела такой день не нажать, и файл не должен быть обходом.
    const csv = ['date,flow', '2026-12-12,Light', '2026-12-13,Light', '2026-12-14,Heavy'].join('\n');
    const r = parseCycleCsv(csv, '2026-12-13');
    expect(r.days.map((d) => d.date)).toEqual(['2026-12-12', '2026-12-13']);
    expect(r.to).toBe('2026-12-13');
    expect(r.skippedFuture).toBe(1);
  });

  it('«сильная» и «normal» про боль и настроение — не менструация', () => {
    for (const csv of [
      'Date,Mood\n2026-07-01,normal', 'Date,Headache\n2026-07-01,moderate', 'Date,Energy\n2026-07-01,low',
      'Дата;Отметки\n01.07.2026;Боль: сильная', 'Date,Period length\n2026-07-01,4', 'Date,Period day\n2026-07-01,2',
    ]) expect([csv, parseCycleCsv(csv).days]).toEqual([csv, []]);
    // А рядом с болью про саму менструацию — по-прежнему она.
    expect(parseCycleCsv('Дата;Отметки\n01.07.2026;Боль: сильная, выделения: слабые').days[0]?.bleeding).toBe('light');
    expect(parseCycleCsv('Date,Notes\n2026-07-01,Heavy flow').days[0]?.bleeding).toBe('heavy');
  });

  it('«строка — показатель»: уровень рядом с названием, чужие показатели мимо', () => {
    const levels = (csv: string) => parseCycleCsv(csv).days.map((d) => `${d.date.slice(8)} ${d.bleeding}`);
    expect(levels('date,type,value\n2026-07-01,period,heavy\n2026-07-02,period,medium\n2026-07-03,mood,normal\n2026-07-04,headache,moderate'))
      .toEqual(['01 heavy', '02 medium']);
    expect(levels('date,type,value\n2026-07-01,Menstrual flow,light')).toEqual(['01 light']);
    expect(levels('type,creationDate,value\nHKCategoryTypeIdentifierMenstrualFlow,2026-07-01,HKCategoryValueMenstrualFlowLight\nHKCategoryTypeIdentifierMenstrualFlow,2026-07-02,HKCategoryValueMenstrualFlowUnspecified'))
      .toEqual(['01 light', '02 medium']);
    expect(levels('Дата;Показатель;Значение\n01.07.2026;Выделения;обильные\n02.07.2026;Выделения;средние\n03.07.2026;Настроение;обычное\n04.07.2026;Головная боль;средняя'))
      .toEqual(['01 heavy', '02 medium']);
    expect(levels('Дата;Заметки;Отметки\n01.07.2026;начались месячные;обильные\n02.07.2026;болит голова;средние\n03.07.2026;;Не обильные'))
      .toEqual(['01 heavy', '02 medium', '03 light']);
    expect(levels('Date,Notes\n2026-07-01,heavy (3)\n2026-07-02,Headache: heavy')).toEqual(['01 heavy']);
    expect(levels('Дата;Отметки\n01.07.2026;Довольно обильные')).toEqual(['01 heavy']);
    expect(levels('Дата;Интенсивность\n01.07.2026;сильная\n02.07.2026;средняя')).toEqual(['01 heavy', '02 medium']);
    expect(levels('Date,Period day\n2026-07-01,yes\n2026-07-02,no')).toEqual(['01 medium', '02 none']);
    expect(levels('Дата;Выделения за день\n01.07.2026;3\n02.07.2026;1')).toEqual(['01 heavy', '02 light']);
  });

  it('без колонки выделений уровень ищется по остальным ячейкам', () => {
    // Часть выгрузок кладёт всё отмеченное за день в одну колонку.
    const csv = ['Дата;Отметки', '01.03.2026;Обильные'].join('\n');
    const r = parseCycleCsv(csv);
    expect(r.days).toEqual([{ date: '2026-03-01', bleeding: 'heavy' }]);
  });

  it('файл без даты не импортируется', () => {
    const r = parseCycleCsv(['вес;настроение', '60;хорошее'].join('\n'));
    expect(r.days).toHaveLength(0);
    expect(r.dateColumn).toBeNull();
  });

  it('пустой файл не роняет разбор', () => {
    expect(parseCycleCsv('').days).toHaveLength(0);
    expect(parseCycleCsv('date,flow').days).toHaveLength(0);
  });
});
