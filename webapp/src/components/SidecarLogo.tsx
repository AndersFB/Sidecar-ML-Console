import logo from '../assets/logo.svg?raw';
import logoMark from '../assets/logo-mark.svg?raw';

/** The shared Sidecar ML logo kit, embedded for the single-file console build. */
export function SidecarLogo({ size = 28, tile = true }: { size?: number; tile?: boolean }) {
  return (
    <img
      src={`data:image/svg+xml,${encodeURIComponent(tile ? logo : logoMark)}`}
      width={size}
      height={size}
      alt="Sidecar ML"
    />
  );
}
