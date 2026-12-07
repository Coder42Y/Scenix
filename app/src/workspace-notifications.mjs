const summaries = {
  awaiting: '有一项操作等待审批',
  complete: '处理完成',
  failed: '处理失败',
};

export function notifyWorkspacePhase({ Notification, window, active, project, event, send }) {
  if (event.type !== 'phase' || project.id === active || !Object.hasOwn(summaries, event.phase) || window.isDestroyed()) return;
  try {
    if (!Notification.isSupported()) return;
    const notification = new Notification({ title: `Scenix · ${project.label}`, body: summaries[event.phase] });
    notification.once('click', () => {
      if (window.isDestroyed()) return;
      window.show();
      window.focus();
      send({ type: 'activate', workspaceId: project.id });
    });
    notification.show();
  } catch {
    // Notification delivery is best-effort. The sidebar and approval gate stay live.
  }
}
