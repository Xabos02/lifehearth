import { useEffect, useState } from 'react';
import { useNavigate } from 'react-router';
import { ReminderCard } from '../features/tasks/ReminderCard';
import { hasUnsaved } from './ui/unsaved';

const remindIn = (search: string) => new URLSearchParams(search).get('remind');

/** Мост от сервис-воркера к роутеру. Когда пользователь жмёт пуш-уведомление и
 *  приложение уже открыто, SW шлёт {type:'open-url', url}. Переходим на нужный
 *  экран БЕЗ перезагрузки — чтобы открывался конкретный чат, а не просто
 *  приложение (раньше SW делал только focus()).
 *
 *  Напоминание о задаче (?remind=<id>, push-sw.js) — не экран, а карточка
 *  поверх того, что открыто: переход закрыл бы начатую форму. Список, а не одно
 *  значение: под новой карточкой может остаться форма, открытая из прежней. */
export function SwNavBridge() {
  const navigate = useNavigate();
  const [cards, setCards] = useState(() => [remindIn(location.search)].filter((id) => id !== null));
  // Приложение запустил сам тап: адрес чистим, иначе обновление страницы
  // открыло бы карточку снова.
  useEffect(() => {
    if (remindIn(location.search) !== null) navigate('/', { replace: true });
  }, [navigate]);
  useEffect(() => {
    if (!('serviceWorker' in navigator)) return;
    const onMsg = (e: MessageEvent) => {
      const d = e.data as { type?: string; url?: string } | null;
      if (!d || d.type !== 'open-url' || typeof d.url !== 'string') return;
      try {
        const u = new URL(d.url, location.origin);
        const id = remindIn(u.search);
        if (id !== null) {
          setCards((all) => [...all.filter((x) => x !== id), id]);
          return;
        }
        const base = import.meta.env.BASE_URL.replace(/\/$/, ''); // '/lifehearth' (prod) | '' (dev)
        let path = u.pathname + u.search;
        // '/life-hub' — адрес до переезда 07.09: его несут уведомления, пришедшие
        // раньше, и SW до обновления. Без этой ветки роутер получал чужой
        // префикс целиком и показывал «страница не найдена».
        for (const b of [base, '/life-hub']) {
          if (b && (path === b || path.startsWith(b + '/') || path.startsWith(b + '?'))) {
            path = path.slice(b.length) || '/';
            break;
          }
        }
        // Напоминание о привычках приходит каждый день: начатую форму оно не закрывает.
        if (path === '/more/habits' && hasUnsaved()) return;
        navigate(path);
      } catch {
        /* битый url — игнорируем */
      }
    };
    navigator.serviceWorker.addEventListener('message', onMsg);
    return () => navigator.serviceWorker.removeEventListener('message', onMsg);
  }, [navigate]);
  return cards.map((id, i) => (
    <ReminderCard key={id} id={id} top={i === cards.length - 1} onClose={() => setCards((all) => all.filter((x) => x !== id))} />
  ));
}
