import { MantineProvider } from '@mantine/core';
import '@mantine/core/styles.css';
import '@mantine/notifications/styles.css';
import { Notifications } from '@mantine/notifications';
import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { useHostColorScheme } from 'vscode-panel-kit/ui';
import { App } from './App';
import { gitClCssVariablesResolver, gitClTheme } from './ui/theme';

function Root() {
  const { forceColorScheme } = useHostColorScheme();
  return (
    <MantineProvider
      theme={gitClTheme}
      cssVariablesResolver={gitClCssVariablesResolver}
      forceColorScheme={forceColorScheme}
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
