import { useEffect, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { A2uiSurface } from '@a2ui/react';
import { MessageProcessor } from '@a2ui/web_core/v0_9';
import { basicCatalog } from '@a2ui/web_core/v0_9/basic_catalog';

function App() {
  const [surfaces, setSurfaces] = useState([]);
  const [busy, setBusy] = useState(false);
  const [text, setText] = useState('');
  const [error, setError] = useState('');

  async function run(input) {
    setBusy(true);
    setText('');
    setError('');
    try {
      await window.scenix.run(input);
    } catch (failure) {
      setError(failure.message);
    } finally {
      setBusy(false);
    }
  }

  const [processor] = useState(() => new MessageProcessor([basicCatalog], action => run(action)));
  useEffect(() => {
    const sync = () => setSurfaces(Array.from(processor.model.surfacesMap.values()));
    const created = processor.onSurfaceCreated(sync);
    const deleted = processor.onSurfaceDeleted(sync);
    const stopSurfaces = window.scenix.onSurface(messages => processor.processMessages(messages));
    const stopText = window.scenix.onText(delta => setText(current => current + delta));
    return () => {
      created.unsubscribe();
      deleted.unsubscribe();
      stopSurfaces();
      stopText();
    };
  }, [processor]);

  return (
    <main>
      <h1>Scenix</h1>
      {surfaces.length === 0 && (
        <button type="button" onClick={() => run(null)} disabled={busy}>生成演示面板</button>
      )}
      {busy && <p role="status">执行中</p>}
      {text && <p>{text}</p>}
      {error && <p role="alert">{error}</p>}
      {surfaces.map(surface => (
        <fieldset key={surface.id} data-surface-id={surface.id} disabled={busy} aria-label="演示面板">
          <A2uiSurface surface={surface} />
        </fieldset>
      ))}
    </main>
  );
}

createRoot(document.getElementById('root')).render(<App />);
