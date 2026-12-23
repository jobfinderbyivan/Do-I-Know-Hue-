// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { Sheet } from './Sheet';

afterEach(cleanup);

describe('Sheet', () => {
  it('is a labelled aria-modal dialog; focus moves into it and returns to the opener when it closes', () => {
    const opener = document.createElement('button');
    document.body.appendChild(opener);
    opener.focus();
    const { rerender } = render(<Sheet open onClose={() => undefined} title="Leaderboard"><input aria-label="field" /></Sheet>);
    const dialog = screen.getByRole('dialog', { name: 'Leaderboard' });
    expect(dialog.getAttribute('aria-modal')).toBe('true');
    expect(document.activeElement).toBe(dialog);
    rerender(<Sheet open={false} onClose={() => undefined} title="Leaderboard"><input aria-label="field" /></Sheet>);
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(document.activeElement).toBe(opener);
    opener.remove();
  });

  it('a parent that passes a NEW onClose on every render does not pull focus out of a field being typed in', () => {
    const { rerender } = render(<Sheet open onClose={() => undefined} title="T"><input aria-label="field" /></Sheet>);
    const input = screen.getByLabelText('field');
    input.focus();
    for (let i = 0; i < 3; i++) {
      rerender(<Sheet open onClose={() => void i} title="T"><input aria-label="field" /></Sheet>);
      expect(document.activeElement).toBe(input);
    }
  });

  it('Tab wraps inside the sheet in both directions', () => {
    render(<Sheet open onClose={() => undefined} title="T"><input aria-label="a" /><button type="button">b</button></Sheet>);
    const dialog = screen.getByRole('dialog');
    const buttons = dialog.querySelectorAll<HTMLElement>('button, input');
    const last = buttons[buttons.length - 1] as HTMLElement;
    last.focus();
    const tab = new KeyboardEvent('keydown', { key: 'Tab', bubbles: true, cancelable: true });
    last.dispatchEvent(tab);
    expect(tab.defaultPrevented).toBe(true);
    expect(dialog.contains(document.activeElement)).toBe(true);
    expect(document.activeElement).not.toBe(last);
    const first = buttons[0] as HTMLElement;
    first.focus();
    const back = new KeyboardEvent('keydown', { key: 'Tab', shiftKey: true, bubbles: true, cancelable: true });
    first.dispatchEvent(back);
    expect(document.activeElement).toBe(last);
  });

  it('Escape closes from inside the dialog and from the document, the close button works, and the backdrop closes', () => {
    const onClose = vi.fn();
    render(<Sheet open onClose={onClose} title="T">x</Sheet>);
    fireEvent.keyDown(screen.getByRole('dialog'), { key: 'Escape' });
    expect(onClose).toHaveBeenCalledTimes(1);
    fireEvent.keyDown(document.body, { key: 'Escape' });
    expect(onClose).toHaveBeenCalledTimes(2);
    fireEvent.click(screen.getByRole('button', { name: 'Close' }));
    expect(onClose).toHaveBeenCalledTimes(3);
    fireEvent.click(document.querySelector('.hue-sheet-backdrop') as Element);
    expect(onClose).toHaveBeenCalledTimes(4);
  });
});
