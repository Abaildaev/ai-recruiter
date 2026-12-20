// Панель переписок в «Обучении». На узком экране тот же список открывается в диалоге.
export function conversationPanel({ $, el, button, icon, today, date, clock, state, select, edit, search, busy }) {
  const drawer = $('threadDrawer'), pane = $('threads'), editor = $('threadEditor');
  const collapsed = matchMedia('(max-width: 960px)');
  let archive = false, hidden = false, menuChat, lookup = 0, found = new Map(), filterTimer;
  let prior = '', lastSearch = '', queryPending = false;
  const query = () => $('threadSearch').value.trim().toLowerCase();
  const arrange = () => {
    drawer.close();
    if (collapsed.matches) drawer.append(pane);
    else $('studio').prepend(pane);
    pane.hidden = !collapsed.matches && hidden;
    $('openThreads').title = collapsed.matches || hidden ? 'Показать чаты' : 'Скрыть чаты';
    $('openThreads').setAttribute('aria-expanded', String(!collapsed.matches && !hidden));
    $('quickNew').hidden = !collapsed.matches && !hidden;
    $('studio').classList.toggle('withList', !collapsed.matches && !hidden);
  };
  $('openThreads').prepend(icon('panel'));
  $('newThread').prepend(icon('plus'));
  $('quickNew').append(icon('plus'));
  $('chatDetails').append(icon('more'));
  pane.querySelector('.threadFind').prepend(icon('find'));
  $('openThreads').onclick = () => {
    if (collapsed.matches) {
      drawer.showModal();
      $('openThreads').setAttribute('aria-expanded','true');
      $('newThread').focus({preventScroll:true});
      $('threadList').querySelector('[aria-current=true]')?.scrollIntoView({block:'nearest'});
    } else {
      if (matchMedia('(min-width:1001px) and (max-width:1235px)').matches && $('studio').dataset.view !== 'talk') {
        document.querySelector('.switcher [data-view=talk]').click();
        hidden = false;
        arrange();
        return;
      }
      hidden = !hidden;
      arrange();
    }
  };
  drawer.onclose = () => {
    $('openThreads').setAttribute('aria-expanded', String(!collapsed.matches && !hidden));
  };
  drawer.onclick = (e) => { if (e.target === drawer) drawer.close(); };
  $('threadClose').onclick = () => drawer.close();
  collapsed.addEventListener('change', arrange);
  arrange();

  function clearSearch() {
    clearTimeout(filterTimer);
    $('threadSearch').value = '';
    found.clear();
    queryPending = false;
    lastSearch = '';
    lookup++;
  }
  function draw() {
    const s = state();
    if (!s?.chats) return;
    const term = query(), archived = s.chats.filter(c => c.archived).length;
    const list = s.chats.filter(c => term ? c.title.toLowerCase().includes(term) || found.has(c.id) : c.archived === archive);
    const key = JSON.stringify([list, s.chatId, archive, archived, term, queryPending, [...found.values()], list.map(c => busy(c.id))]);
    if (prior === key) return;
    prior = key;
    const toggle = $('toggleArchive');
    toggle.setAttribute('aria-pressed', String(archive));
    toggle.replaceChildren(icon(archive ? 'back' : 'archive'), archive ? 'Все чаты' : 'Архив', el('span','push',String(archived)));
    toggle.hidden = Boolean(term);
    const rows = [], groups = new Map();
    for (const chat of list) {
      const when = chat.last_at || chat.created_at;
      const group = term ? (chat.archived ? 'В архиве' : 'Результаты поиска') :
        chat.pinned ? 'Закреплённые' : today(when) ? 'Сегодня' : 'Ранее';
      if (!groups.has(group)) groups.set(group,[]);
      const match = found.get(chat.id);
      const row = el('div','threadRow');
      row.setAttribute('role','listitem');
      const open = button('', () => {
        drawer.close();
        select(chat.id,match?.id);
      },'threadOpen');
      open.setAttribute('aria-current',String(chat.id === s.chatId));
      open.setAttribute('aria-label',chat.title);
      open.title = chat.title;
      const top = el('span','threadTitle');
      if (chat.pinned) top.append(icon('pin'));
      top.append(el('span','',chat.title));
      const timestamp = el('span','threadDate',today(when) ? clock(when) : date(when));
      const preview = match ? match.excerpt : busy(chat.id) ? 'Готовлю ответ…' : chat.pending ? 'Ждёт подтверждения' :
        chat.id === 'main' ? 'Hermes и Telegram' : chat.latest || (chat.last_id ? 'Личное сообщение' : 'Пока нет сообщений');
      const line = el('span','threadPreview');
      line.append(el('span',!match && (chat.pending || busy(chat.id)) ? 'pending' : '',preview.replace(/[\r\n]+/g,' ')),timestamp);
      open.append(top,line);
      const more = button('',() => showDetails(chat),'quiet threadMenu');
      more.append(icon('more'));
      more.setAttribute('aria-label','Настройки чата «' + chat.title + '»');
      row.append(open,more);
      groups.get(group).push(row);
    }
    for (const [group,items] of groups) rows.push(el('p','threadGroup',group),...items);
    if (!rows.length) rows.push(el('p','dim noThreads', queryPending ? 'Ищу в сообщениях…' : term ? 'Совпадений нет' : 'Архив пуст'));
    $('threadList').replaceChildren(...rows);
  }
  function find() {
    const seq = ++lookup, term = query();
    clearTimeout(filterTimer);
    found.clear();
    queryPending = Boolean(term);
    lastSearch = term;
    draw();
    if (!term) return;
    filterTimer = setTimeout(async () => {
      const result = await search(term);
      if (seq !== lookup) return;
      queryPending = false;
      found = new Map((result || []).map(m => [m.chat_id,m]));
      draw();
    },220);
  }
  $('threadSearch').oninput = find;
  $('toggleArchive').onclick = () => { archive = !archive; draw(); };
  async function newThread() {
    clearSearch();
    archive = false;
    drawer.close();
    draw();
    $('newThread').disabled = $('quickNew').disabled = true;
    try { await select(null); }
    finally { $('newThread').disabled = $('quickNew').disabled = false; }
  }
  $('newThread').onclick = $('quickNew').onclick = newThread;

  function showDetails(chat) {
    if (!chat) return;
    menuChat = chat;
    $('threadError').textContent = '';
    $('threadName').value = chat.title;
    $('pinThread').replaceChildren(icon('pin'),chat.pinned ? 'Открепить' : 'Закрепить');
    $('archiveThread').hidden = chat.id === 'main';
    $('archiveThread').replaceChildren(icon('archive'),chat.archived ? 'Восстановить' : 'В архив');
    $('threadHelp').textContent = chat.id === 'main'
      ? 'Прежняя переписка и сообщения из Hermes и Telegram остаются в общем чате.'
      : 'История сохраняется в этом чате. Подтверждённые знания доступны во всех чатах текущего режима.';
    editor.showModal();
    $('threadName').select();
  }
  const active = () => state()?.chats?.find(c => c.id === state().chatId);
  $('chatDetails').onclick = () => showDetails(active());
  $('threadCancel').onclick = () => editor.close();
  async function update(fields) {
    const chat = menuChat;
    const controls = [...$('threadForm').elements];
    controls.forEach(b => b.disabled = true);
    try {
      const done = await edit(chat.id,fields);
      if (!done) {
        $('threadError').textContent = $('error').textContent || 'Не удалось сохранить изменения.';
        return;
      }
      editor.close();
      if (fields.archived === false) { archive = false; clearSearch(); draw(); }
    } finally { controls.forEach(b => b.disabled = false); }
  }
  $('threadForm').onsubmit = (e) => {
    e.preventDefault();
    const title = $('threadName').value.trim();
    if (!title) { $('threadError').textContent = 'Укажите название чата.'; return; }
    update({title});
  };
  $('pinThread').onclick = () => update({pinned:!menuChat.pinned});
  $('archiveThread').onclick = () => update({archived:!menuChat.archived});
  $('restoreThis').onclick = async () => {
    if (await edit(state().chatId,{archived:false})) { archive = false; clearSearch(); draw(); }
  };
  return {
    active,
    render() {
      const chat = active();
      if (!chat) return;
      $('chatTitle').textContent = $('chatTitle').title = chat.title;
      $('archivedNote').hidden = !chat.archived;
      $('studio').classList.toggle('readOnlyChat',chat.archived);
      if (lastSearch !== query()) find();
      else draw();
    },
    close() { drawer.close(); editor.close(); },
    reset() {
      clearSearch();
      archive = false;
      menuChat = null;
      prior = '';
      drawer.close();
      editor.close();
      $('threadName').value = '';
      $('chatTitle').title = $('chatTitle').textContent = '';
      $('threadError').textContent = '';
      $('threadList').replaceChildren();
    },
  };
}
