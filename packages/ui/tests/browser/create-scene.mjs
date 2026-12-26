export async function start(page, scene, insets) {
  await page.load('phone-scripted', { kind: 'phone', language: 'zh-Hans', calm: true, scene, insets });
  await page.run(() => {
    const { sources } = window.scripted;
    window.commands = [];
    for (const source of sources) {
      const { id, ask } = source;
      const picker = {
        now: { model: 'basic', speed: 'standard' },
        models: [
          { id: 'basic', name: 'Everyday', levels: [], speeds: [] },
          {
            id: 'other', name: 'Workshop', levels: [{ id: 'low' }, { id: 'high' }], level: 'low',
            speeds: [{ id: 'fast', times: 2, more: true }, { id: 'ultrafast', paid: true }],
          },
        ],
      };
      source.ask = async (name, params) => {
        window.commands.push({ name, id, ...params });
        if (name === 'check') return {};
        if (name === 'projects') return [
          { id: 'shop', name: 'Coffee shop', path: `/${id}/shop`, repo: 'one', at: 2 },
          { id: 'cove', name: 'Cove', path: `/${id}/cove`, repo: id, at: 1 },
        ];
        if (name === 'models') return picker;
        if (name === 'model') return { ...picker, now: { ...picker.now, ...params } };
        return ask(name, params);
      };
      const off = source.on((event) => {
        if (event.t !== 'hello') return;
        off();
        const host = { ...event.host, agents: event.host.agents.map((one) => ({ ...one, may: [...one.may, 'model'] })) };
        queueMicrotask(() => source.tell({ t: 'host', host: { ...host, can: { ...host.can, models: true, check: true } } }));
      });
      source.start();
    }
  });
  await page.settle();
}
