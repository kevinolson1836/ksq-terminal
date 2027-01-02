import type { ITheme } from '@xterm/xterm';

export interface Theme { id: string; name: string; accent: string; colors: ITheme }

const ansi = (list: string): ITheme => {
  const c = list.split(' ').map((x) => `#${x}`);
  return {
    background: c[0], foreground: c[1], cursor: c[2], selectionBackground: c[3],
    black: c[4], red: c[5], green: c[6], yellow: c[7], blue: c[8], magenta: c[9], cyan: c[10], white: c[11],
    brightBlack: c[12], brightRed: c[13], brightGreen: c[14], brightYellow: c[15], brightBlue: c[16], brightMagenta: c[17], brightCyan: c[18], brightWhite: c[19],
  };
};

// background foreground cursor selection, then the 16 terminal colors
export const THEMES: Theme[] = [
  { id: 'ksquare', name: 'K-Square', accent: '#0fbdaf', colors: ansi('1b1c20 dfe1e5 0fbdaf 2f4f50 2a2c32 f0716b 7cc77a e3b556 6ea8f2 c792e0 3cc4b8 cfd2d8 787d88 ff8f88 98dd95 f5cd78 90c0ff dbaef0 67ddd2 f7f8fa') },
  { id: 'monokai', name: 'Monokai', accent: '#a6e22e', colors: ansi('272822 f8f8f2 f8f8f0 49483e 1e1f1c f92672 a6e22e e6db74 66d9ef ae81ff a1efe4 f8f8f2 75715e ff6b9d c3f05a fff09a 8fe5f7 c7a6ff c0f7ee ffffff') },
  { id: 'dracula', name: 'Dracula', accent: '#bd93f9', colors: ansi('282a36 f8f8f2 f8f8f2 44475a 21222c ff5555 50fa7b f1fa8c bd93f9 ff79c6 8be9fd f8f8f2 6272a4 ff6e6e 69ff94 ffffa5 d6acff ff92df a4ffff ffffff') },
  { id: 'tokyo', name: 'Tokyo Night', accent: '#7aa2f7', colors: ansi('1a1b26 c0caf5 c0caf5 33467c 15161e f7768e 9ece6a e0af68 7aa2f7 bb9af7 7dcfff a9b1d6 565f89 f7768e 9ece6a e0af68 7aa2f7 bb9af7 7dcfff c0caf5') },
  { id: 'gruvbox', name: 'Gruvbox', accent: '#fabd2f', colors: ansi('282828 ebdbb2 ebdbb2 504945 282828 cc241d 98971a d79921 458588 b16286 689d6a a89984 928374 fb4934 b8bb26 fabd2f 83a598 d3869b 8ec07c ebdbb2') },
  { id: 'nord', name: 'Nord', accent: '#88c0d0', colors: ansi('2e3440 d8dee9 d8dee9 4c566a 3b4252 bf616a a3be8c ebcb8b 81a1c1 b48ead 88c0d0 e5e9f0 6c7a93 bf616a a3be8c ebcb8b 81a1c1 b48ead 8fbcbb eceff4') },
  { id: 'amber', name: 'Amber CRT', accent: '#ffb000', colors: ansi('160f05 ffb84d ffb000 5a3c00 2a1c08 ff7043 d9b13b ffcf5c e0a050 ff9e6b f2c879 ffd9a0 8f6a33 ff8a65 eccb5a ffe08a f0b970 ffb48c ffdf9e fff0d6') },
  { id: 'daylight', name: 'Daylight', accent: '#00796f', colors: ansi('fbfbf9 24262b 00796f bfe0dc 24262b b3261e 2c6e2f 8a5a00 1a5fb4 8b3a9e 00706a 5c616b 6b707a c62828 33803a 966300 2468c4 9a45ae 007a73 24262b') },
  { id: 'solarized', name: 'Solarized Light', accent: '#1f78b4', colors: ansi('fdf6e3 52676f 52676f e6dfc8 073642 dc322f 6b7a00 916c00 1f78b4 d33682 1f7f78 586e75 6f7f80 cb4b16 586e75 657b83 4f6a75 6c71c4 4b6a6a 002b36') },
];

export const theme = (id: string): Theme => THEMES.find((t) => t.id === id) ?? THEMES[0];
