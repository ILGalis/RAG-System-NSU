(() => {
    "use strict";
    const $ = id => document.getElementById(id);
    const queue = [];
    const busy = new Map();
    const errors = new Map();
    let documents = [];
    let owner = false;
    let uploading = false;
    let loaded = false;
    let active = true;
    let refreshing = false;
    let poll;
    let revision = 0;
    let pollDelay = 3000;
    let candidate = null;
    let pollingSince = Date.now();
    const pending = item => ["pending", "processing"].includes(item.status);
    const labels = {
        pending: "Ожидает обработки", processing: "Обрабатывается",
        ready: "Готов для AI-помощника", failed: "Ошибка обработки"
    };
    const dateFormat = new Intl.DateTimeFormat("ru-RU", {
        day: "numeric", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit"
    });

    function element(tag, className, text) {
        const node = document.createElement(tag);
        node.className = className;
        if (text) node.textContent = text;
        return node;
    }

    function failure(item) {
        const reason = String(item.error_message || "").split(":")[0];
        return ({
            document_read_failed: "Не удалось прочитать документ. Проверьте файл и его формат.",
            empty_document: "Не найден текст. Для скана понадобится версия с текстовым слоем.",
            unsupported_format: "Этот формат пока не обрабатывается.",
            embedding_failed: "Не удалось подготовить текст для поиска.",
            storage_failed: "Не удалось сохранить данные для поиска."
        })[reason] || "Файл сохранён, но AI-помощник не может использовать его в ответах.";
    }

    const MATERIAL_ICONS = {
        download: '<path d="M12 3v12m-4-4 4 4 4-4M4 16v4h16v-4"/>',

        remove: '<path d="M3 6h18M9 6V3h6v3M5 6l1 15h12l1-15M10 10v7m4-7v7"/>'
    };


    function createMaterialIcon(name) {
        const svg = document.createElementNS(
            "http://www.w3.org/2000/svg",
            "svg"
        );

        svg.setAttribute("viewBox", "0 0 24 24");
        svg.setAttribute("aria-hidden", "true");

        svg.innerHTML = MATERIAL_ICONS[name];

        return svg;
    }


    function createMaterialButton(
        label,
        icon,
        handler,
        disabled = false
    ) {
        const button = document.createElement("button");

        button.type = "button";

        button.className = "material-action material-action-icon";

        button.title = label;
        button.setAttribute("aria-label", label);

        button.disabled = disabled;

        button.append(createMaterialIcon(icon));

        button.addEventListener("click", handler);

        return button;
    }


    function card(item) {
        const id = String(item.id);
        const row = element("article", "material-item");
        row.dataset.id = id;
        const header = element("div", "material-item-header");
        const format = (item.file_type || CourseFiles.ext(item.source_name)).toUpperCase();
        const badge = element("span", "material-item-icon", format);
        const info = element("div", "material-item-body");
        const title = element("button", "material-item-name", item.source_name);
        title.type = "button";
        title.title = "Открыть документ";
        title.addEventListener("click", () => openSourcePreview({ ...item, document_id: id }, title));
        title.disabled = busy.has(id);
        const date = Date.parse(item.created_at);
        const meta = [CourseFiles.size(item.file_size), Number.isFinite(date) && dateFormat.format(date)];
        const status = element("span", "material-status", busy.get(id) || labels[item.status] || "Статус неизвестен");
        status.dataset.status = item.status;
        info.append(title, element("div", "material-item-meta", meta.filter(Boolean).join(" · ")), status);
        header.append(badge, info);
        const actions = element("div", "material-actions");
        const download = createMaterialButton("Скачать оригинал", "download",
            () => run(item, "Скачивание…", () => CourseFiles.download(id, item.source_name)), busy.has(id));
        download.setAttribute("aria-label", "Скачать " + item.source_name);
        actions.append(download);
        if (owner) {
            const remove = createMaterialButton("Удалить документ", "remove", () => {
                candidate = item;
                $("delete-material-name").textContent = item.source_name;
                const dialog = $("delete-material-dialog");
                dialog.returnValue = "";
                dialog.showModal();
            }, busy.has(id) || uploading);
            remove.classList.add("material-action-delete");
            remove.setAttribute("aria-label", "Удалить " + item.source_name);
            actions.append(remove);
        }
        header.append(actions);
        row.append(header);
        if (item.status === "failed") row.append(element("p", "material-action-note", failure(item)));
        if (errors.has(id)) {
            const error = element("p", "material-action-error", errors.get(id));
            error.setAttribute("role", "alert");
            row.append(error);
        }
        return row;
    }

    const fileNames = { one: "файл", few: "файла", many: "файлов" };
    const fileRules = new Intl.PluralRules("ru");
    function pluralFiles(n) {
        return fileNames[fileRules.select(n)] || "файлов";
    }

    function render() {
        const query = $("materials-search").value.toLocaleLowerCase("ru").trim();
        const items = documents.filter(doc =>
            doc.source_name.toLocaleLowerCase("ru").includes(query)
        );
        const list = $("materials-list");
        const top = list.scrollTop;
        const focus = list.contains(document.activeElement) ? document.activeElement : null;
        const oldRow = focus?.closest("article")?.dataset.id;
        list.replaceChildren(...items.map(card));
        list.scrollTop = top;
        if (oldRow) {
            const row = [...list.children].find(r => r.dataset.id === oldRow);
            const target = row?.querySelector("." + focus.classList[0] +
                (focus.classList.contains("material-action-delete") ? ".material-action-delete" : ""));
            target?.focus({ preventScroll: true });
        }
        const processing = documents.filter(pending).length;
        const count = [documents.length + " " + pluralFiles(documents.length)];
        if (processing) count.push("В обработке " + processing);
        if (query) count.push("Найдено " + items.length);
        $("materials-count").textContent = loaded ? count.join(" · ") : "";
        $("materials-search").hidden = !documents.length && !query;
        $("materials-loading").hidden = loaded || !refreshing;
        $("materials-empty").hidden = !loaded || !!documents.length;
        $("materials-no-results").hidden = !documents.length || !!items.length;
        list.hidden = !items.length;
        $("materials-refresh").disabled = refreshing || uploading;
    }

    function schedule() {
        clearTimeout(poll);
        if (active && !document.hidden && !uploading && documents.some(pending)) {
            if (Date.now() - pollingSince > 300000) {
                $("materials-poll-note").hidden = false;
                return;
            }
            poll = setTimeout(() => refresh(false), pollDelay);
            pollDelay = Math.min(30000, Math.round(pollDelay * 1.5));
        }
    }

    async function refresh(manual = true) {
        if (!active || uploading || (document.hidden && !manual)) return;
        clearTimeout(poll);
        const current = ++revision;
        refreshing = true;
        if (manual) {
            pollingSince = Date.now();
            $("materials-poll-note").hidden = true;
            pollDelay = 3000;
            $("materials-error").textContent = "";
        }
        $("materials-refresh").disabled = true;
        $("materials-loading").hidden = loaded;
        try {
            const result = await NsuApi.request(CourseFiles.path());
            if (current !== revision) return;
            if (!Array.isArray(result) || result.some(d => !d?.id || typeof d.source_name !== "string")) {
                throw new Error("Сервер вернул некорректный список документов.");
            }
            const changed = !loaded || JSON.stringify(documents) !== JSON.stringify(result);
            documents = result;
            loaded = true;
            $("materials-error").textContent = "";
            if (changed) {
                if (activeSourcePreview && !documents.some(item =>
                    String(item.id) === String(activeSourcePreview.source.document_id))) {
                    closeSourcePreview();
                    $("materials-notice").textContent = "Документ больше недоступен.";
                }
                pollingSince = Date.now();
                $("materials-poll-note").hidden = true;
                pollDelay = 3000;
                render();
            }
        } catch (error) {
            if (current !== revision) return;
            $("materials-error").textContent = error.message + (loaded ? " Список может быть устаревшим." : "");
            if ([401, 403, 404].includes(error.status)) {
                courseUnavailable(error.message);
                active = false;
                documents = [];
                loaded = false;
                render();
            }
        } finally {
            if (current === revision) {
                refreshing = false;
                $("materials-loading").hidden = true;
                $("materials-refresh").disabled = false;
                schedule();
            }
        }
    }

    function renderQueue() {
        const section = $("upload-queue");
        section.hidden = !queue.length;
        const top = section.scrollTop;
        section.replaceChildren(...queue.map(entry => {
            const row = element("div", "selected-file");
            const info = element("div", "selected-file-info");
            info.append(element("strong", "", entry.file.name),
                element("small", "", CourseFiles.size(entry.file.size) + " · " + entry.status));
            if (entry.error) info.append(element("small", "material-action-error", entry.error));
            const remove = element("button", "selected-file-remove", "×");
            remove.type = "button";
            remove.setAttribute("aria-label", "Убрать " + entry.file.name);
            remove.disabled = uploading;
            remove.onclick = () => {
                queue.splice(queue.indexOf(entry), 1);
                $("upload-error").textContent = "";
                $("upload-summary").textContent = "";
                renderQueue();
            };
            row.append(info, remove);
            return row;
        }));
        section.scrollTop = top;
        const submit = $("document-upload-button");
        submit.disabled = uploading || !queue.length || !owner;
        submit.textContent = uploading ? "Загрузка…" : !queue.length ? "Загрузить файлы"
            : (queue.some(e => e.error) ? "Повторить загрузку" : "Загрузить") +
              " (" + queue.length + ") · " + CourseFiles.size(queue.reduce((n, e) => n + e.file.size, 0));
        $("document-file").disabled = uploading || !owner;
    }

    function select(files) {
        if (!owner || uploading || $("document-file").disabled) return;
        const problems = [];
        for (const file of files) {
            const error = CourseFiles.validate(file);
            if (error) problems.push(file.name + " — " + error);
            else if (!queue.some(e => e.file.name === file.name && e.file.size === file.size &&
                e.file.lastModified === file.lastModified)) queue.push({ file, status: "В очереди" });
        }
        $("upload-summary").textContent = "";
        $("upload-error").textContent = problems.join("\n");
        renderQueue();
    }

    function invalidate() {
        revision++;
        refreshing = false;
        clearTimeout(poll);
    }

    async function upload(event) {
        event.preventDefault();
        if (!owner || uploading || !queue.length || !active) return;
        if (queue.some(e => e.uncertain) &&
            !confirm("Сервер не подтвердил часть загрузок. Проверьте список, чтобы не создать копии. Повторить?")) return;
        invalidate();
        uploading = true;
        const batch = [...queue];
        let saved = 0;
        $("upload-error").textContent = "";
        $("materials-notice").textContent = "";
        render();
        try {
            for (const [index, entry] of batch.entries()) {
                if (!active) break;
                $("upload-summary").textContent = "Загружается " + (index + 1) + " из " + batch.length;
                entry.status = "Загружается…";
                entry.error = "";
                renderQueue();
                const data = new FormData();
                CourseFiles.append(data, entry.file);
                try {
                    const item = await NsuApi.request(CourseFiles.path(), { method: "POST", body: data });
                    if (!item.id || !item.source_name) {
                        throw Object.assign(new Error("Загрузка не подтверждена."), { uncertain: true });
                    }
                    saved++;
                    queue.splice(queue.indexOf(entry), 1);
                    documents.unshift(item);
                    loaded = true;
                    render();
                } catch (error) {
                    entry.status = error.uncertain ? "Результат неизвестен" : "Не загружен";
                    entry.uncertain = error.uncertain;
                    entry.error = error.message;
                    if ([401, 403, 404, 429].includes(error.status) || error.uncertain) break;
                }
            }
        } finally {
            uploading = false;
            if (saved) {
                $("materials-search").value = "";
                $("materials-list").scrollTop = 0;
            }
            $("upload-summary").textContent = "Загружено " + saved + " из " + batch.length +
                (queue.length ? ". Проверьте оставшиеся файлы." : ". Следите за обработкой в списке.");
            renderQueue();
            render();
            await refresh();
        }
    }

    function forget(id, message) {
        invalidate();
        documents = documents.filter(item => String(item.id) !== id);
        errors.delete(id);
        if (activeSourcePreview && String(activeSourcePreview.source.document_id) === id) closeSourcePreview();
        $("materials-notice").textContent = message;
        render();
        refresh();
    }

    async function run(item, label, action) {
        const id = String(item.id);
        if (busy.has(id) || !active) return;
        busy.set(id, label);
        errors.delete(id);
        $("materials-notice").textContent = "";
        render();
        try {
            await action();
        } catch (error) {
            if (error.code === "document_not_found") forget(id, error.message);
            else {
                errors.set(id, error.message);
                if (error.uncertain) refresh();
            }
        } finally {
            busy.delete(id);
            render();
        }
    }

    document.addEventListener("course:loaded", event => {
        owner = event.detail.owner_id === getCurrentUserId();
        $("materials-upload-card").hidden = !owner;
        refresh();
        if (owner) {
            CourseFiles.configure($("document-file"), $("document-file-hint"));
            renderQueue();
        }
    });

    $("delete-material-dialog").addEventListener("close", event => {
        const item = candidate;
        candidate = null;
        if (!item || !owner || event.target.returnValue !== "delete") return;
        run(item, "Удаление…", async () => {
            await NsuApi.request(CourseFiles.path(item.id), { method: "DELETE" });
            forget(String(item.id), "Документ «" + item.source_name + "» удалён.");
        });
    });
    document.addEventListener("document:missing", event => forget(String(event.detail), "Документ больше недоступен."));
    const zone = $("file-drop-zone");
    zone.addEventListener("dragover", event => {
        event.preventDefault();
        if (!uploading) zone.classList.add("drag-active");
    });
    zone.addEventListener("dragleave", () => zone.classList.remove("drag-active"));
    zone.addEventListener("drop", event => {
        event.preventDefault();
        zone.classList.remove("drag-active");
        select(event.dataTransfer.files);
    });
    $("document-file").addEventListener("change", event => {
        select(event.target.files);
        event.target.value = "";
    });
    $("document-upload-form").addEventListener("submit", upload);
    $("materials-search").addEventListener("input", () => {
        $("materials-list").scrollTop = 0;
        render();
    });
    $("materials-refresh").addEventListener("click", () => refresh());
    document.addEventListener("visibilitychange", () => {
        if (document.hidden) clearTimeout(poll);
        else if (courseUser && !refreshing) refresh(false);
    });
    function stop() {
        active = false;
        invalidate();
    }
    window.addEventListener("pagehide", stop);
    document.addEventListener("course:unavailable", stop);
})();