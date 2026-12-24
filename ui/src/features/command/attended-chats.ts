/** Kept apart from the assistant, so that the app can ask without loading it. */
let attends: ((chatId: string) => boolean) | null = null;

export function setAttendedChats(next: ((chatId: string) => boolean) | null): void {
  attends = next;
}

/** The assistant is showing and saying what happens in this chat, so a pop-up would only repeat it. */
export const isChatAttended = (chatId: string | null): boolean => chatId !== null && (attends?.(chatId) ?? false);
