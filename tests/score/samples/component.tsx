import { useState } from 'react';

type Props = {
  title: string;
  items: { id: number; label: string; done?: boolean }[];
  onPick?: (id: number) => void;
};

/** A list that can hide what is done. */
export function TodoList({ title, items, onPick }: Props) {
  const [hideDone, setHideDone] = useState<boolean>(false);
  const shown = hideDone ? items.filter((item) => !item.done) : items;
  return (
    <section className="todo">
      <h2>{title}</h2>
      <label>
        <input type="checkbox" checked={hideDone} onChange={() => setHideDone(!hideDone)} />
        Hide done
      </label>
      <ul>
        {shown.map((item) => (
          <li key={item.id} onClick={() => onPick?.(item.id)}>
            {item.done ? <s>{item.label}</s> : item.label}
          </li>
        ))}
      </ul>
    </section>
  );
}

export const first = <T,>(list: T[]): T | undefined => list[0];
