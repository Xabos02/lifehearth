import type { LucideIcon } from 'lucide-react';
import {
  GFaBook,
  GFaBriefcase,
  GFaBullseye,
  GFaDumbbell,
  GFaFilm,
  GFaFolderSolid,
  GFaHeartSolid,
  GFaHouse,
  GFaLightbulbSolid,
  GFaPlane,
  GFaSackDollar,
  GFaUtensils,
} from '../../components/ui/glyphs';

/** Значки папок заметок — как плитки папок в макете Abacus 04 (FA solid).
 *
 *  В базе у папки по-прежнему лежит эмодзи (`NoteFolder.emoji`): схема, синк и
 *  бэкап не меняются, а старые папки получают значок сами. Выбор в окне папки
 *  пишет эмодзи своей пары. Эмодзи не из списка (старые версии, импорт) — общий
 *  значок папки. */
export const FOLDER_ICONS: { emoji: string; icon: LucideIcon }[] = [
  { emoji: '📁', icon: GFaFolderSolid },
  { emoji: '💼', icon: GFaBriefcase },
  { emoji: '🏠', icon: GFaHouse },
  { emoji: '💡', icon: GFaLightbulbSolid },
  { emoji: '📚', icon: GFaBook },
  { emoji: '✈️', icon: GFaPlane },
  { emoji: '🍽️', icon: GFaUtensils },
  { emoji: '💪', icon: GFaDumbbell },
  { emoji: '❤️', icon: GFaHeartSolid },
  { emoji: '💰', icon: GFaSackDollar },
  { emoji: '🎯', icon: GFaBullseye },
  { emoji: '🎬', icon: GFaFilm },
];

// Селектор вариантов (U+FE0F) у эмодзи то есть, то нет — сравниваем без него.
const bare = (s: string) => s.replace(/️/g, '');
const BY_EMOJI = new Map(FOLDER_ICONS.map((f) => [bare(f.emoji), f.icon]));

export const folderIcon = (emoji: string | undefined): LucideIcon =>
  BY_EMOJI.get(bare(emoji ?? '')) ?? GFaFolderSolid;
