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
    const dialog = document.getElementById("material-preview-dialog");
    if (dialog?.open) dialog.close();

    if (sourcePreviewTrigger?.isConnected) {
        sourcePreviewTrigger.focus({ preventScroll: true });
        sourcePreviewTrigger.scrollIntoView({ block: "nearest", inline: "nearest" });
    }

    sourcePreviewTrigger = null;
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
        "/static/js/source-text-preview.js?v=3"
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


function reportSourceError(state, error) {
    if (activeSourcePreview !== state || error.name === "AbortError") return;
    if (error.status === 403 || error.status === 404) {
        getSourcePreviewElement("content").replaceChildren();
        getSourcePreviewElement("download").disabled = true;
        getSourcePreviewElement("toolbar").hidden = true;
        if (error.code === "document_not_found") {
            document.dispatchEvent(new CustomEvent("document:missing", { detail: state.source.document_id }));
        }
    }
    const message = error.status || error.uncertain ? error.message :
        "Не удалось показать документ. Попробуйте скачать оригинал.";
    setSourcePreviewStatus(message, true);
}

async function openSourcePreview(source, trigger = document.activeElement) {
    resetSourcePreview();
    sourcePreviewTrigger = trigger;

    const state = {
        source, controller: new AbortController(), page: 0, rendering: false, downloading: false
    };
    activeSourcePreview = state;
    const title = getSourcePreviewElement("name");
    title.textContent = source.source_name || "Документ";
    title.title = title.textContent;
    const reference = getSourcePreviewElement("reference");
    reference.textContent = CourseFiles.reference(source);
    reference.title = reference.textContent;
    const quote = getSourcePreviewElement("quote");
    quote.textContent = source.quote || "";
    quote.hidden = !quote.textContent;

    getSourcePreviewElement("").hidden = false;
    const dialog = document.getElementById("material-preview-dialog");
    if (dialog && !dialog.open) dialog.showModal();
    getSourcePreviewElement("close").focus({ preventScroll: true });
    setSourcePreviewStatus("Загрузка документа…");

    try {
        const signal = state.controller.signal;
        // В чате документ мог быть удалён после формирования ответа.
        const doc = dialog ? source : await NsuApi.request(CourseFiles.path(source.document_id), { signal });
        if (activeSourcePreview !== state) return;
        if (String(doc.id) !== String(source.document_id) || String(doc.space_id) !== getSpaceId()) {
            throw new Error("Некорректный документ.");
        }
        state.format = doc.file_type || CourseFiles.ext(doc.source_name);
        title.textContent = title.title = doc.source_name || title.textContent;
        const page = CourseFiles.pageNumbers(source)[0] || 1;
        getSourcePreviewElement("download").disabled = false;
        if (["pdf", "txt", "docx"].includes(state.format)) {
            const blob = await CourseFiles.original(source.document_id, signal);
            if (activeSourcePreview !== state) return;
            if (state.format === "pdf") await showSourcePdf(state, blob, page);
            else await showSourceText(state, blob, state.format);
        } else {
            setSourcePreviewStatus("Предпросмотр недоступен. Скачайте оригинал.");
        }
    } catch (error) {
        reportSourceError(state, error);
    }
}

async function downloadSourceOriginal() {
    const state = activeSourcePreview;
    if (!state || state.downloading) return;
    state.downloading = true;
    const button = getSourcePreviewElement("download");
    button.disabled = true;
    try {
        await CourseFiles.download(state.source.document_id, state.source.source_name, state.controller.signal);
    } catch (error) {
        reportSourceError(state, error);
        if ([403, 404].includes(error.status)) return;
    } finally {
        state.downloading = false;
    }
    if (activeSourcePreview === state) button.disabled = false;
}

function turnPage(delta) {
    const state = activeSourcePreview;
    if (!state || state.rendering) return;
    const page = state.page + delta;
    if (state.pdf) renderSourcePdfPage(state, page);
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

    getSourcePreviewElement("prev").addEventListener("click", () => turnPage(-1));
    getSourcePreviewElement("next").addEventListener("click", () => turnPage(1));
    document.addEventListener("keydown", event => {
        if (event.key === "Escape" && activeSourcePreview) {
            event.preventDefault();
            closeSourcePreview();
        }
    });
    document.getElementById("material-preview-dialog")?.addEventListener("cancel", event => {
        event.preventDefault();
        closeSourcePreview();
    });
    document.addEventListener("course:unavailable", closeSourcePreview);
    window.addEventListener("pagehide", resetSourcePreview);
}

document.addEventListener("DOMContentLoaded", initSourcePreview);
