import { db } from '../../db/db';
import { alive, create, update } from '../../db/repo';
import type { LearningItem, LearningLog } from '../../db/types';
import { isDateKey, todayKey } from '../../lib/dates';

/** Записать занятие: сколько минут человек сидел над материалом в этот день.
 *
 *  Занятия за один день СКЛАДЫВАЮТСЯ, а не заменяют друг друга: сел утром на
 *  час, вечером добавил ещё два — за день три, а не два. Заменяющая запись
 *  тихо съедала бы половину работы, и заметить это можно было бы только по
 *  осевшему темпу через неделю.
 *
 *  Складываются только занятия. Шаг прогресса пишет в тот же день свою строку
 *  без минут (ProgressStepper), и занятие раньше прилипало к ней — удалить
 *  ошибочное занятие значило бы стереть и историю прогресса. */
export async function logSession(
  item: LearningItem,
  minutes: number,
  note = '',
  date = todayKey(),
): Promise<void> {
  if (!Number.isFinite(minutes) || minutes <= 0) return;
  const sameDay = alive(await db.learningLogs.where('itemId').equals(item.id).toArray()).find(
    (l) => l.date === date && (l.minutes ?? 0) > 0,
  );
  if (sameDay) {
    await update(db.learningLogs, sameDay.id, {
      minutes: (sameDay.minutes ?? 0) + minutes,
      // Пустую заметку не затираем: у первой записи дня она может быть
      // единственной осмысленной.
      note: note.trim() || sameDay.note,
    });
    return;
  }
  await create(db.learningLogs, {
    itemId: item.id,
    date,
    // Лог хранит абсолютный прогресс на эту дату — берём текущий, потому что
    // запись времени сама по себе прогресс не двигает.
    // ponytail: у занятия задним числом это прогресс на сегодня, а не на тот
    // день. value занятий никто не читает; понадобится прогресс по месяцам —
    // брать строки без минут.
    value: item.progressCurrent,
    minutes,
    note: note.trim(),
  });
}

/** Поправить записанное занятие. День, где занятие уже есть, второе не
 *  поглощает: обе строки остаются, и ошибочный перенос можно вернуть.
 *
 *  Пишется только то, что человек изменил против `log` — строки, с которой
 *  открылась форма. Пока она открыта, другое устройство могло прибавить к
 *  этому дню время, и правка одной заметки вернула бы прежние минуты. */
export async function editSession(
  log: LearningLog,
  next: { minutes: number; note: string; date: string },
): Promise<void> {
  if (!(next.minutes > 0) || !isDateKey(next.date)) return;
  const note = next.note.trim();
  const changes = {
    ...(next.minutes !== log.minutes && { minutes: next.minutes }),
    ...(note !== (log.note ?? '') && { note }),
    ...(next.date !== log.date && { date: next.date }),
  };
  if (Object.keys(changes).length > 0) await update(db.learningLogs, log.id, changes);
}
