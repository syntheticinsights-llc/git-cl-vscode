import { MantineProvider } from '@mantine/core';
import '@mantine/core/styles.css';
import '@mantine/notifications/styles.css';
import { Notifications } from '@mantine/notifications';
import { StrictMode, useEffect, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { App } from './App';
import { observeHostColorScheme, readHostColorScheme, type HostColorScheme } from './host/hostTheme';
import { isVsCodeHost } from './host/vscodeHost';
import { gitClCssVariablesResolver, gitClTheme } from './ui/theme';

function Root() {
  const hostMode = isVsCodeHost();
  const [hostScheme, setHostScheme] = useState<HostColorScheme>(() => (hostMode ? readHostColorScheme() : 'light'));
  useEffect(() => {
    if (!hostMode) return undefined;
    setHostScheme(readHostColorScheme());
    return observeHostColorScheme(setHostScheme);
  }, [hostMode]);
  return (
    <MantineProvider
      theme={gitClTheme}
      cssVariablesResolver={gitClCssVariablesResolver}
      defaultColorScheme="auto"
      {...(hostMode ? { forceColorScheme: hostScheme } : {})}
    >
      <Notifications position="bottom-center" autoClose={4_500} limit={3} />
      <App />
    </MantineProvider>
  );
}

const root = document.getElementById('root');
if (root !== null) {
  createRoot(root).render(
    <StrictMode>
      <Root />
    </StrictMode>,
  );
}
