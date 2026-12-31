const pad = (value: number) => String(value).padStart(2, "0");

export const localDateInputValue = (date: Date) =>
  `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;

function businessDeadline(due: Date) {
  const minutes = due.getHours() * 60 + due.getMinutes();
  if (minutes > 18 * 60) {
    due.setDate(due.getDate() + 1);
    due.setHours(9, 0);
  } else if (minutes < 9 * 60) {
    due.setHours(9, 0);
  }
  while (due.getDay() === 0 || due.getDay() === 6) {
    due.setDate(due.getDate() + 1);
    due.setHours(9, 0);
  }
  return `${localDateInputValue(due)}T${pad(due.getHours())}:${pad(due.getMinutes())}`;
}

export function defaultWorkOrderDeadline(openedAt = new Date()) {
  const due = new Date(openedAt);
  due.setDate(due.getDate() + 3);
  return businessDeadline(due);
}

export function normalizeWorkOrderDeadline(value: string) {
  return value ? businessDeadline(new Date(value)) : "";
}
