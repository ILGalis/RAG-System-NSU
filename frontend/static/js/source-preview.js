const SOURCE_PDF_ROOT = "/static/vendor/pdfjs/";
const SOURCE_PDF_VERSION = "6.5.438-nsu2";

let activeSourcePreview = null;
let sourcePreviewTrigger = null;


/* Доступ к документам */

function getSourcePreviewElement(name) {
    return document.getElementById(
        `source-preview${name ? `-${name}` : ""}`
    );
}


function setSourcePreviewStatus(message, isError = false) {
    const status = getSourcePreviewElement("status");

    status.textContent = message;
    status.hidden = !message;

    status.classList.toggle("is-error", isError);
}


function getSourceDocumentUrl(source) {
    const spaceId = getChatSpaceId();
    const documentId = String(source.document_id ?? "");

    if (
        !/^[1-9]\d*$/.test(spaceId || "") ||
        !/^[1-9]\d*$/.test(documentId)
    ) {
        throw new Error(
            "Не указан идентификатор документа или курса."
        );
    }

    return `/spaces/${encodeURIComponent(spaceId)}/documents/${encodeURIComponent(documentId)}/download`;
}


async function fetchSourceDocument(source, signal) {
    const token = getChatAccessToken();

    if (!token) {
        window.location.href = "../login.html";

        throw new Error("Требуется авторизация.");
    }

    const response = await fetch(
        getSourceDocumentUrl(source),
        {
            headers: {
                Authorization: `Bearer ${token}`
            },

            cache: "no-store",

            signal
        }
    );

    if (response.status === 401) {
        clearChatAuthData();

        window.location.href = "../login.html";

        throw new Error("Сессия истекла.");
    }

    if (!response.ok) {
        const data = await readChatResponse(response);
        const message = data?.error?.message;

        if (response.status === 403) {
            throw Object.assign(
                new Error("Нет доступа к документу."),
                { status: 403 }
            );
        }

        if (response.status === 404) {
            throw Object.assign(
                new Error(message || "Документ не найден."),
                { status: 404 }
            );
        }

        throw new Error(
            message || "Не удалось получить документ."
        );
    }

    return response.blob();
}


/* Состояние панели */

function resetSourcePreview() {
    const state = activeSourcePreview;

    activeSourcePreview = null;

    getSourcePreviewElement("content").replaceChildren();

    getSourcePreviewElement("toolbar").hidden = true;
    getSourcePreviewElement("download").disabled = true;

    getSourcePreviewElement("page").textContent = "";

    getSourcePreviewElement("quote").replaceChildren();
    getSourcePreviewElement("quote").hidden = true;

    setSourcePreviewStatus("");

    if (!state) {
        return;
    }

    state.controller.abort();

    if (state.renderTask) {
        state.renderTask.cancel();
    }

    if (state.pdfTask) {
        state.pdfTask.destroy().catch(() => {});
    }
}


function closeSourcePreview() {
    resetSourcePreview();

    getSourcePreviewElement("").hidden = true;

    if (sourcePreviewTrigger?.isConnected) {
        sourcePreviewTrigger.focus();
    }

    sourcePreviewTrigger = null;
}


/* Форматы документов */

function getSourceFormat(source, blob) {
    const mime = blob.type
        .split(";")[0]
        .toLowerCase();

    if (mime === "application/pdf") {
        return "pdf";
    }

    if (
        mime ===
        "application/vnd.openxmlformats-officedocument.wordprocessingml.document"
    ) {
        return "docx";
    }

    if (mime === "text/plain") {
        return "txt";
    }

    if (!mime || mime === "application/octet-stream") {
        const extension = String(source.source_name || "")
            .split(".")
            .pop()
            .toLowerCase();

        if (["pdf", "docx", "txt"].includes(extension)) {
            return extension;
        }
    }

    return null;
}


/* Просмотр PDF */

async function showSourcePdf(state, blob, page) {
    let pdfjs;

    try {
        pdfjs = await import(
            `${SOURCE_PDF_ROOT}build/pdf.mjs?v=${SOURCE_PDF_VERSION}`
        );

    } catch (error) {
        console.error(
            "Ошибка подключения PDF.js:",
            error
        );

        throw new Error(
            "Не удалось подключить PDF.js."
        );
    }

    if (activeSourcePreview !== state) {
        return;
    }

    const bytes = new Uint8Array(
        await blob.arrayBuffer()
    );

    if (activeSourcePreview !== state) {
        return;
    }

    pdfjs.GlobalWorkerOptions.workerSrc =
        `${SOURCE_PDF_ROOT}build/pdf.worker.mjs?v=${SOURCE_PDF_VERSION}`;

    state.pdfTask = pdfjs.getDocument({
        data: bytes,

        cMapUrl: `${SOURCE_PDF_ROOT}cmaps/`,

        cMapPacked: true,

        standardFontDataUrl:
            `${SOURCE_PDF_ROOT}standard_fonts/`,

        wasmUrl:
            `${SOURCE_PDF_ROOT}wasm/`,

        iccUrl:
            `${SOURCE_PDF_ROOT}iccs/`,

        isEvalSupported: false
    });

    state.pdf = await state.pdfTask.promise;

    if (activeSourcePreview !== state) {
        return;
    }

    getSourcePreviewElement("toolbar").hidden = false;

    const pageExists =
        Number.isSafeInteger(page) &&
        page > 0 &&
        page <= state.pdf.numPages;

    const rendered = await renderSourcePdfPage(
        state,
        pageExists ? page : 1
    );

    if (
        rendered &&
        !pageExists &&
        activeSourcePreview === state
    ) {
        setSourcePreviewStatus(
            "Указанная страница отсутствует. " +
            "Открыта первая страница.",
            true
        );
    }
}


async function renderSourcePdfPage(state, number) {
    if (
        activeSourcePreview !== state ||
        !state.pdf ||
        state.rendering ||
        number < 1 ||
        number > state.pdf.numPages
    ) {
        return false;
    }

    state.rendering = true;

    const previous = getSourcePreviewElement("prev");
    const next = getSourcePreviewElement("next");
    const content = getSourcePreviewElement("content");

    previous.disabled = true;
    next.disabled = true;

    setSourcePreviewStatus("Загрузка страницы...");

    try {
        const page = await state.pdf.getPage(number);

        if (activeSourcePreview !== state) {
            return false;
        }

        const viewport = page.getViewport({
            scale: 1
        });

        const availableWidth = Math.max(
            1,
            content.clientWidth - 20
        );

        const scale =
            availableWidth / viewport.width;

        const ratio = Math.min(
            window.devicePixelRatio || 1,
            2
        );

        const display = page.getViewport({
            scale
        });

        const rendered = page.getViewport({
            scale: scale * ratio
        });

        const canvas = document.createElement("canvas");

        canvas.width = Math.ceil(rendered.width);
        canvas.height = Math.ceil(rendered.height);

        canvas.style.width = `${display.width}px`;
        canvas.style.height = "auto";

        canvas.setAttribute(
            "aria-label",
            `Страница ${number}`
        );

        state.renderTask = page.render({
            canvas,
            viewport: rendered
        });

        await state.renderTask.promise;

        if (activeSourcePreview !== state) {
            return false;
        }

        content.replaceChildren(canvas);

        content.scrollTop = 0;

        state.page = number;

        getSourcePreviewElement("page").textContent =
            `${number} / ${state.pdf.numPages}`;

        setSourcePreviewStatus("");

        return true;

    } catch (error) {
        if (activeSourcePreview === state) {
            console.error(
                "Ошибка отображения PDF:",
                error
            );

            setSourcePreviewStatus(
                "Не удалось отобразить страницу PDF.",
                true
            );
        }

        return false;

    } finally {
        state.renderTask = null;
        state.rendering = false;

        if (activeSourcePreview === state) {
            previous.disabled =
                !state.page ||
                state.page <= 1;

            next.disabled =
                !state.page ||
                state.page >= state.pdf.numPages;
        }
    }
}


/* Просмотр TXT и DOCX */

async function showSourceText(state, blob, format) {
    const {
        readSourceDocument,
        renderSourceText
    } = await import(
        "/static/js/source-text-preview.js?v=2"
    );

    if (activeSourcePreview !== state) {
        return;
    }

    const documentIndex = await readSourceDocument(
        blob,
        format,
        state.controller.signal
    );

    if (activeSourcePreview !== state) {
        return;
    }

    if (
        !documentIndex.text.trim() &&
        !documentIndex.element.querySelector("img")
    ) {
        setSourcePreviewStatus(
            "В документе не найден текст."
        );

        return;
    }

    getSourcePreviewElement("toolbar").hidden = true;

    const content = getSourcePreviewElement("content");

    const result = renderSourceText(
        content,
        documentIndex,
        state.source
    );

    if (result === "missing") {
        setSourcePreviewStatus(
            "Не удалось найти точное совпадение цитаты."
        );

    } else if (result === "ambiguous") {
        setSourcePreviewStatus(
            "Цитата встречается в нескольких местах документа."
        );

    } else {
        setSourcePreviewStatus("");
    }
}


/* Открытие источника */

async function openSourcePreview(source) {
    const trigger = document.activeElement;

    resetSourcePreview();

    sourcePreviewTrigger = trigger;

    const state = {
        source,

        controller: new AbortController(),

        page: 0,

        rendering: false,

        downloading: false
    };

    activeSourcePreview = state;

    const pages = getSourcePages(source);

    const panel = getSourcePreviewElement("");

    const title = getSourcePreviewElement("name");

    title.textContent =
        source.source_name || "Документ";

    title.title = title.textContent;

    getSourcePreviewElement("reference").textContent =
        pages.length
            ? `Страницы источника: ${pages.join(", ")}`
            : "";

    panel.hidden = false;

    getSourcePreviewElement("close").focus();

    setSourcePreviewStatus("Загрузка документа...");

    try {
        const blob = await fetchSourceDocument(
            source,
            state.controller.signal
        );

        if (activeSourcePreview !== state) {
            return;
        }

        getSourcePreviewElement("download").disabled =
            false;

        const format = getSourceFormat(source, blob);

        if (format === "pdf") {
            await showSourcePdf(
                state,
                blob,
                pages[0] || 1
            );

        } else if (
            format === "txt" ||
            format === "docx"
        ) {
            await showSourceText(
                state,
                blob,
                format
            );

        } else {
            setSourcePreviewStatus(
                "Предпросмотр этого формата недоступен. " +
                "Оригинал можно скачать."
            );
        }

    } catch (error) {
        if (
            activeSourcePreview === state &&
            error.name !== "AbortError"
        ) {
            console.error(
                "Ошибка открытия источника:",
                error
            );

            setSourcePreviewStatus(
                error.message ||
                "Не удалось открыть документ.",
                true
            );
        }
    }
}


/* Скачивание оригинала */

async function downloadSourceOriginal() {
    const state = activeSourcePreview;

    if (!state || state.downloading) {
        return;
    }

    state.downloading = true;

    const button = getSourcePreviewElement("download");

    button.disabled = true;

    try {
        const blob = await fetchSourceDocument(
            state.source,
            state.controller.signal
        );

        if (activeSourcePreview !== state) {
            return;
        }

        const url = URL.createObjectURL(blob);

        const link = document.createElement("a");

        link.href = url;

        link.download = (
            state.source.source_name || "document"
        ).split(/[\\/]/).pop();

        document.body.append(link);

        link.click();
        link.remove();

        setTimeout(
            () => URL.revokeObjectURL(url),
            30000
        );

    } catch (error) {
        if (
            activeSourcePreview === state &&
            error.name !== "AbortError"
        ) {
            if (
                error.status === 403 ||
                error.status === 404
            ) {
                resetSourcePreview();
            }

            setSourcePreviewStatus(
                error.message ||
                "Не удалось скачать документ.",
                true
            );
        }

    } finally {
        state.downloading = false;

        if (activeSourcePreview === state) {
            button.disabled = false;
        }
    }
}


/* Инициализация */

function initSourcePreview() {
    getSourcePreviewElement("close")
        .addEventListener(
            "click",
            closeSourcePreview
        );

    getSourcePreviewElement("download")
        .addEventListener(
            "click",
            downloadSourceOriginal
        );

    getSourcePreviewElement("prev")
        .addEventListener("click", () => {
            const state = activeSourcePreview;

            if (state?.page > 1) {
                renderSourcePdfPage(
                    state,
                    state.page - 1
                );
            }
        });

    getSourcePreviewElement("next")
        .addEventListener("click", () => {
            const state = activeSourcePreview;

            if (
                state?.pdf &&
                state.page < state.pdf.numPages
            ) {
                renderSourcePdfPage(
                    state,
                    state.page + 1
                );
            }
        });

    document.addEventListener("keydown", event => {
        if (
            event.key === "Escape" &&
            activeSourcePreview
        ) {
            closeSourcePreview();
        }
    });
}


document.addEventListener(
    "DOMContentLoaded",
    initSourcePreview
);