/** The button in YouTube's player that turns the subtitles on and off. */

const BUTTON_CLASS = 'interlyn-subtitles-button';
const TOOLTIP_CLASS = 'interlyn-subtitles-tooltip';
/** Between the button and its label, as the player has it. */
const TOOLTIP_GAP = 22;
const SVG = 'http://www.w3.org/2000/svg';

/** The button beside YouTube's own subtitle button; the same element if it is already there. */
export function placeButton(player: HTMLElement, onClick: () => void): HTMLButtonElement | null {
  const there = player.querySelector<HTMLButtonElement>(`.${BUTTON_CLASS}`);
  if (there) return there;
  const neighbour = player.querySelector('.ytp-subtitles-button');
  if (!neighbour) return null;
  const doc = player.ownerDocument;
  const button = doc.createElement('button');
  button.type = 'button';
  button.className = `ytp-button ${BUTTON_CLASS}`;
  Object.assign(button.style, {
    display: 'inline-flex',
    alignItems: 'center',
    justifyContent: 'center',
    verticalAlign: 'top',
  });
  const icon = doc.createElementNS(SVG, 'svg');
  icon.setAttribute('viewBox', '0 0 24 24');
  icon.setAttribute('aria-hidden', 'true');
  icon.style.cssText = 'width:24px;height:24px';
  // Interlyn's own icon (assets/brand), on the pixel grid of this size.
  const draw = (x: number, y: number, width: number, height: number, rx: number) => {
    const rect = doc.createElementNS(SVG, 'rect');
    for (const [name, value] of Object.entries({ x, y, width, height, rx }))
      rect.setAttribute(name, String(value));
    rect.setAttribute('fill', '#fff');
    icon.append(rect);
  };
  draw(2, 2, 20, 20, 7);
  draw(6, 8, 12, 3, 1.5);
  draw(6, 13, 8, 3, 1.5);
  button.append(icon);
  button.addEventListener('click', (event) => {
    event.stopPropagation();
    // Only the reader turns on what spends their tokens, never a script of the page.
    if (event.isTrusted) onClick();
  });
  neighbour.before(button);
  addTooltip(player, button);
  return button;
}

/** A label like those of the player's own buttons, which it keeps to itself. */
function addTooltip(player: HTMLElement, button: HTMLElement): void {
  const doc = player.ownerDocument;
  const label = doc.documentElement.lang.startsWith('zh')
    ? '\u53cc\u8bed\u5b57\u5e55'
    : 'Bilingual subtitles';
  button.setAttribute('aria-label', `${label} (Interlyn)`);
  const tooltip = doc.createElement('div');
  tooltip.className = TOOLTIP_CLASS;
  tooltip.textContent = label;
  tooltip.setAttribute('aria-hidden', 'true');
  tooltip.setAttribute('translate', 'no');
  Object.assign(tooltip.style, {
    position: 'absolute',
    zIndex: '1003',
    padding: '5px 9px',
    borderRadius: '8px',
    background: 'rgba(0, 0, 0, 0.3)',
    color: '#eee',
    font: "500 13px/15px 'YouTube Noto', Roboto, Arial, Helvetica, sans-serif",
    textShadow: '0 0 2px #000',
    whiteSpace: 'nowrap',
    pointerEvents: 'none',
    transform: 'translate(-50%, -100%)',
  });
  const show = () => {
    const [at, frame] = [button.getBoundingClientRect(), player.getBoundingClientRect()];
    tooltip.style.left = `${at.left + at.width / 2 - frame.left}px`;
    tooltip.style.top = `${at.top - frame.top - TOOLTIP_GAP}px`;
    player.append(tooltip);
  };
  const hide = () => tooltip.remove();
  button.addEventListener('mouseenter', show);
  button.addEventListener('mouseleave', hide);
  button.addEventListener('focus', () => button.matches(':focus-visible') && show());
  button.addEventListener('blur', hide);
}

export function removeButton(doc: Document): void {
  doc.querySelectorAll(`.${BUTTON_CLASS}, .${TOOLTIP_CLASS}`).forEach((button) => button.remove());
}

export function paintButton(button: HTMLButtonElement, on: boolean): void {
  const pressed = String(on);
  if (button.getAttribute('aria-pressed') === pressed) return;
  button.setAttribute('aria-pressed', pressed);
  // The blue tile of the toolbar icon when on, its outline when off.
  const tile = button.querySelector('rect');
  tile?.setAttribute('fill', on ? '#0a6cff' : 'none');
  tile?.setAttribute('stroke', on ? '#0a6cff' : '#fff');
  tile?.setAttribute('stroke-width', '2');
}
