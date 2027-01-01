import { isVsCodeHost } from 'vscode-panel-kit/client';
import { copyTextInHost } from '../api/gitClHostActions';

/** Copies text via the VS Code host clipboard when embedded, or falls back to browser clipboard APIs. */
export async function copyTextSafe(text: string): Promise<boolean> {
  if (isVsCodeHost()) {
    copyTextInHost(text);
    return true;
  }
  try {
    if (navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(text);
      return true;
    }
  } catch {
    // Plain HTTP LAN origins block navigator.clipboard; fall back to execCommand.
  }
  const textarea = document.createElement('textarea');
  textarea.value = text;
  textarea.setAttribute('readonly', '');
  textarea.style.position = 'fixed';
  textarea.style.opacity = '0';
  document.body.appendChild(textarea);
  textarea.select();
  const ok = document.execCommand('copy');
  document.body.removeChild(textarea);
  return ok;
}
