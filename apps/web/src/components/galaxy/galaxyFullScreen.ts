/**
 * The board has a button that fills the screen with its frame alone. The rest of this window is
 * then behind it, so what opens there needs the window back.
 */
export const boardFillsScreen = (): boolean =>
  document.fullscreenElement?.matches("[data-galaxy-board-frame]") ?? false;

export function leaveBoardFullScreen(): void {
  if (boardFillsScreen()) void document.exitFullscreen().catch(() => undefined);
}
