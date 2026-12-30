import { Folder, FolderOpen } from 'lucide-react';
import { getIcon } from 'material-file-icons';

const svgCache = new Map<string, string>();

function iconSvg(filename: string): string {
  const cached = svgCache.get(filename);
  if (cached !== undefined) {
    return cached;
  }
  const { svg } = getIcon(filename);
  const sized = svg.includes('style="width:100%;height:100%"')
    ? svg.replace('style="width:100%;height:100%"', 'style="display:block;width:100%;height:100%"')
    : svg.replace('<svg ', '<svg style="display:block;width:100%;height:100%" ');
  svgCache.set(filename, sized);
  return sized;
}

/** VS Code Material file icon, constrained to a square box so SVGs never collapse or overflow. */
export function FileTypeIcon({ filename, size = 16 }: { readonly filename: string; readonly size?: number }) {
  return (
    <span
      aria-hidden
      style={{
        display: 'inline-block',
        flex: 'none',
        width: size,
        height: size,
        lineHeight: 0,
        overflow: 'hidden',
      }}
      dangerouslySetInnerHTML={{ __html: iconSvg(filename) }}
    />
  );
}

/** Restrained neutral folder glyph matching IDE trees without competing with file/status colors. */
export function FolderTypeIcon({ open }: { readonly open: boolean }) {
  const Glyph = open ? FolderOpen : Folder;
  return (
    <Glyph
      size={16}
      strokeWidth={1.6}
      color="var(--mantine-color-dimmed)"
      style={{ flex: 'none', opacity: open ? 0.9 : 0.78 }}
    />
  );
}
