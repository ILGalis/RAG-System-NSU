const DOCUMENT_API = {
    list(spaceId) {
        return `/spaces/${encodeURIComponent(spaceId)}/documents`;
    },

    document(spaceId, documentId) {
        return `${this.list(spaceId)}/${encodeURIComponent(documentId)}`;
    },

    download(spaceId, documentId) {
        return `${this.document(spaceId, documentId)}/download`;
    }
};

const MAX_DOCUMENT_SIZE = 20 * 1024 * 1024;
const ALLOWED_DOCUMENT_EXTENSIONS = ["pdf", "docx", "txt"];

let selectedDocument = null;
let materialsOwner = false;
let materialsUploading = false;
let materialsDocuments = [];
let materialsPoll = null;
let materialsRequest = 0;

const materialsBusy = new Set();
const materialsErrors = new Map();
const failedUploads = new Map();

let uploadAttemptId = 0;
let materialsPageActive = true;


/* Данные страницы и авторизация */

function materialsElement(id) {
    return document.getElementById(id);
}


function getMaterialsSpaceId() {
    return new URLSearchParams(window.location.search).get("space_id");
}


async function materialsFetch(url, options = {}) {
    const token = localStorage.getItem("access_token");

    if (!token) {
        window.location.href = "../login.html";
        throw new Error("Требуется авторизация.");
    }

    const response = await fetch(url, {
        ...options,
        cache: "no-store",
        headers: {
            ...options.headers,
            Authorization: `Bearer ${token}`
        }
    });

    if (response.status === 401) {
        for (const key of [
            "access_token",
            "token_type",
            "user_id",
            "user_role",
            "user_email",
            "user_first_name",
            "user_last_name"
        ]) {
            localStorage.removeItem(key);
        }

        window.location.href = "../login.html";

        throw new Error("Сессия истекла.");
    }

    if (!response.ok) {
        const data = await response.json().catch(() => ({}));

        const message = data?.error?.message ||
            (typeof data.detail === "string" ? data.detail : "");

        throw new Error(
            message || `Ошибка запроса (${response.status}).`
        );
    }

    return response;
}


/* Выбор файла */

function formatFileSize(bytes) {
    if (bytes == null) return "";

    if (bytes < 1024) return `${bytes} Б`;

    if (bytes < 1024 * 1024) {
        return `${(bytes / 1024).toFixed(1)} КБ`;
    }

    return `${(bytes / (1024 * 1024)).toFixed(1)} МБ`;
}


function showUploadError(message) {
    materialsElement("upload-error").textContent = message;
}


function renderSelectedDocument() {
    materialsElement("selected-file").hidden = !selectedDocument;

    materialsElement("selected-file-name").textContent =
        selectedDocument?.name || "";

    materialsElement("selected-file-size").textContent =
        formatFileSize(selectedDocument?.size);

    const button = materialsElement("document-upload-button");

    button.disabled =
        !materialsOwner ||
        !selectedDocument ||
        materialsUploading;

    button.textContent = materialsUploading
        ? "Загрузка..."
        : "Загрузить документ";

    materialsElement("document-file").disabled =
        materialsUploading;

    materialsElement("remove-selected-file").disabled =
        materialsUploading;
}


function setSelectedDocument(file) {
    if (materialsUploading) return;

    let error = "";

    if (file) {
        const extension = file.name.split(".").pop().toLowerCase();

        if (
            !ALLOWED_DOCUMENT_EXTENSIONS.includes(extension) ||
            !file.name.includes(".")
        ) {
            error = "Поддерживаются только PDF, DOCX и TXT.";

        } else if (file.size > MAX_DOCUMENT_SIZE) {
            error = "Максимальный размер файла — 20 МБ.";

        } else if (!file.size) {
            error = "Файл пустой.";
        }
    }

    selectedDocument = error ? null : file;

    if (!selectedDocument) {
        materialsElement("document-file").value = "";
    }

    showUploadError(error);
    renderSelectedDocument();
}


/* Состояния документов */

function getDocumentStatusLabel(status) {
    return {
        pending: "Ожидает обработки",
        processing: "Обрабатывается для AI-помощника",
        ready: "Готов к использованию",
        failed: "Не удалось обработать для AI-помощника"
    }[status] || "Статус неизвестен";
}


function isDocumentProcessing(item) {
    return ["pending", "processing"].includes(item.status);
}


const MATERIAL_ICONS = {
    file: '<path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8zM14 2v6h6"/>',

    download: '<path d="M12 3v12m-4-4 4 4 4-4M4 16v4h16v-4"/>',

    remove: '<path d="M3 6h18M9 6V3h6v3M5 6l1 15h12l1-15M10 10v7m4-7v7"/>',

    retry: '<path d="M20 7v5h-5M4 17v-5h5M5.5 8a7 7 0 0 1 11.6-3L20 8M4 16l2.9 3A7 7 0 0 0 18.5 16"/>'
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
    disabled = false,
    showText = false
) {
    const button = document.createElement("button");

    button.type = "button";

    button.className = showText
        ? "material-action"
        : "material-action material-action-icon";

    button.title = label;
    button.setAttribute("aria-label", label);

    button.disabled = disabled;

    button.append(createMaterialIcon(icon));

    if (showText) {
        button.append(document.createTextNode(label));
    }

    button.addEventListener("click", handler);

    return button;
}


function createMaterialCard(
    name,
    size,
    metaText,
    statusText,
    statusType
) {
    const card = document.createElement("article");

    card.className = "material-item";

    const header = document.createElement("div");

    header.className = "material-item-header";

    const icon = document.createElement("div");

    icon.className = "material-item-icon";
    icon.append(createMaterialIcon("file"));

    const body = document.createElement("div");

    body.className = "material-item-body";

    const title = document.createElement("strong");

    title.className = "material-item-name";
    title.textContent = name;

    const meta = document.createElement("div");

    meta.className = "material-item-meta";

    meta.textContent = [
        formatFileSize(size),
        metaText
    ].filter(Boolean).join(" · ");

    const status = document.createElement("span");

    status.className = "material-status";
    status.dataset.status = statusType;
    status.textContent = statusText;

    body.append(title, meta);

    if (statusText) {
        body.append(status);
    }

    header.append(icon, body);
    card.append(header);

    return card;
}


function createDocumentCard(item) {
    const card = createMaterialCard(
        item.source_name,
        item.file_size,
        "Документ сохранён",
        getDocumentStatusLabel(item.status),
        item.status
    );

    const actions = document.createElement("div");

    actions.className = "material-actions";

    const busy = materialsBusy.has(String(item.id));

    if (!isDocumentProcessing(item)) {
        actions.append(
            createMaterialButton(
                "Скачать оригинал",
                "download",
                () => downloadMaterial(item),
                busy
            )
        );

        if (materialsOwner) {
            const remove = createMaterialButton(
                "Удалить документ",
                "remove",
                () => deleteMaterial(item),
                busy
            );

            remove.classList.add("material-action-delete");

            actions.append(remove);
        }
    }

    if (actions.childElementCount) {
        card.append(actions);
    }

    const error = materialsErrors.get(String(item.id));

    if (error) {
        const message = document.createElement("p");

        message.className = "material-action-error";
        message.setAttribute("role", "alert");
        message.textContent = error;

        card.append(message);
    }

    return card;
}


function createFailedUploadCard(attempt) {
    const card = createMaterialCard(
        attempt.file.name,
        attempt.file.size,
        "",
        attempt.uploading
            ? "Загрузка документа…"
            : "Не удалось загрузить документ",
        attempt.uploading
            ? "processing"
            : "failed"
    );

    if (!attempt.uploading) {
        const actions = document.createElement("div");

        actions.className = "material-actions";

        actions.append(
            createMaterialButton(
                "Повторить",
                "retry",
                () => uploadDocument(attempt.file, attempt.id),
                !materialsOwner || materialsUploading,
                true
            )
        );

        card.append(actions);

        if (attempt.error) {
            const message = document.createElement("p");

            message.className = "material-action-note";
            message.textContent = attempt.error;

            card.append(message);
        }
    }

    return card;
}


/* Список материалов */

function showMaterialsState(state, message = "") {
    for (const name of [
        "loading",
        "empty",
        "unavailable",
        "error",
        "list"
    ]) {
        materialsElement(`materials-${name}`).hidden =
            name !== state;
    }

    materialsElement("materials-error").textContent = message;
}


function renderDocuments() {
    const list = materialsElement("materials-list");

    const cards = [
        ...Array.from(
            failedUploads.values(),
            createFailedUploadCard
        ).reverse(),

        ...materialsDocuments.map(createDocumentCard)
    ];

    list.replaceChildren(...cards);

    showMaterialsState(
        cards.length ? "list" : "empty"
    );
}


function scheduleMaterialsPoll() {
    clearTimeout(materialsPoll);

    if (
        materialsPageActive &&
        materialsDocuments.some(isDocumentProcessing)
    ) {
        materialsPoll = setTimeout(
            () => loadDocuments(false),
            3000
        );
    }
}


async function loadDocuments(showLoading = true) {
    clearTimeout(materialsPoll);

    const request = ++materialsRequest;
    const spaceId = getMaterialsSpaceId();

    if (!spaceId) {
        showMaterialsState(
            "error",
            "Курс не выбран."
        );

        return;
    }

    if (showLoading) {
        showMaterialsState("loading");
    }

    try {
        const response = await materialsFetch(
            DOCUMENT_API.list(spaceId)
        );

        const documents = await response.json();

        if (request !== materialsRequest) return;

        if (!Array.isArray(documents)) {
            throw new Error(
                "Некорректный ответ API документов."
            );
        }

        const changed =
            JSON.stringify(documents) !==
            JSON.stringify(materialsDocuments);

        materialsDocuments = documents;

        if (
            showLoading ||
            changed ||
            materialsElement("materials-list").hidden
        ) {
            renderDocuments();
        }

    } catch (error) {
        if (request !== materialsRequest) return;

        if (failedUploads.size) {
            renderDocuments();

            showUploadError(
                error.message ||
                "Не удалось обновить список материалов."
            );

        } else if (
            showLoading ||
            !materialsDocuments.length
        ) {
            showMaterialsState(
                "error",
                error.message ||
                "Не удалось загрузить материалы."
            );
        }

    } finally {
        if (request === materialsRequest) {
            scheduleMaterialsPoll();
        }
    }
}


/* Загрузка оригинала */

async function uploadDocument(
    file = selectedDocument,
    attemptId = null
) {
    if (
        !materialsOwner ||
        !file ||
        materialsUploading
    ) {
        return;
    }

    const id = attemptId ?? ++uploadAttemptId;

    const attempt = {
        id,
        file,
        uploading: true,
        error: ""
    };

    failedUploads.set(id, attempt);

    materialsUploading = true;

    showUploadError("");

    if (attemptId === null) {
        selectedDocument = null;
        materialsElement("document-file").value = "";
    }

    renderSelectedDocument();
    renderDocuments();

    try {
        const data = new FormData();

        data.append("file", file);

        const response = await materialsFetch(
            DOCUMENT_API.list(getMaterialsSpaceId()),
            {
                method: "POST",
                body: data
            }
        );

        const saved = await response.json().catch(() => null);

        if (saved?.id) {
            materialsDocuments = [
                saved,

                ...materialsDocuments.filter(
                    doc => String(doc.id) !== String(saved.id)
                )
            ];
        }

        failedUploads.delete(id);

        if (materialsPageActive) {
            await loadDocuments(false);
        }

    } catch (error) {
        attempt.uploading = false;

        attempt.error =
            error.message ||
            "Не удалось загрузить документ.";

    } finally {
        materialsUploading = false;

        if (materialsPageActive) {
            renderSelectedDocument();
            renderDocuments();
        }
    }
}


/* Действия с документами */

async function runMaterialAction(item, action) {
    const id = String(item.id);

    if (materialsBusy.has(id)) return;

    materialsBusy.add(id);
    materialsErrors.delete(id);

    renderDocuments();

    try {
        await action();

    } catch (error) {
        materialsErrors.set(
            id,
            error.message ||
            "Не удалось выполнить действие."
        );

    } finally {
        materialsBusy.delete(id);

        renderDocuments();
    }
}


async function downloadMaterial(item) {
    await runMaterialAction(item, async () => {
        const response = await materialsFetch(
            DOCUMENT_API.download(
                getMaterialsSpaceId(),
                item.id
            )
        );

        const url = URL.createObjectURL(
            await response.blob()
        );

        const link = document.createElement("a");

        link.href = url;

        link.download = (
            item.source_name || "document"
        ).split(/[\\/]/).pop();

        document.body.append(link);

        link.click();
        link.remove();

        setTimeout(
            () => URL.revokeObjectURL(url),
            30000
        );
    });
}


async function deleteMaterial(item) {
    if (
        !materialsOwner ||
        isDocumentProcessing(item)
    ) {
        return;
    }

    if (
        !window.confirm(
            `Удалить документ «${item.source_name}»?`
        )
    ) {
        return;
    }

    await runMaterialAction(item, async () => {
        try {
            await materialsFetch(
                DOCUMENT_API.document(
                    getMaterialsSpaceId(),
                    item.id
                ),
                {
                    method: "DELETE"
                }
            );

            materialsDocuments = materialsDocuments.filter(
                doc => String(doc.id) !== String(item.id)
            );

        } finally {
            await loadDocuments(false);
        }
    });
}


/* Инициализация */

function initMaterialsPage() {
    const input = materialsElement("document-file");
    const zone = materialsElement("file-drop-zone");

    materialsElement("materials-upload-card").hidden = true;

    renderSelectedDocument();

    input.addEventListener("change", () => {
        setSelectedDocument(
            input.files[0] || null
        );
    });

    zone.addEventListener("dragover", event => {
        event.preventDefault();

        zone.classList.add("drag-active");
    });

    zone.addEventListener("dragleave", () => {
        zone.classList.remove("drag-active");
    });

    zone.addEventListener("drop", event => {
        event.preventDefault();

        zone.classList.remove("drag-active");

        setSelectedDocument(
            event.dataTransfer?.files?.[0] || null
        );
    });

    materialsElement("remove-selected-file")
        .addEventListener("click", () => {
            setSelectedDocument(null);
        });

    materialsElement("document-upload-form")
        .addEventListener("submit", event => {
            event.preventDefault();

            uploadDocument();
        });

    loadDocuments();
}


document.addEventListener("course:loaded", event => {
    const userId = localStorage.getItem("user_id");

    materialsOwner =
        Boolean(userId) &&
        String(event.detail.owner_id) === userId;

    materialsElement("materials-upload-card").hidden =
        !materialsOwner;

    renderSelectedDocument();

    if (
        materialsDocuments.length ||
        failedUploads.size
    ) {
        renderDocuments();
    }
});


document.addEventListener(
    "DOMContentLoaded",
    initMaterialsPage
);


window.addEventListener("pagehide", () => {
    materialsPageActive = false;

    clearTimeout(materialsPoll);

    materialsRequest++;

    failedUploads.clear();

    selectedDocument = null;
});


window.addEventListener("pageshow", event => {
    materialsPageActive = true;

    if (event.persisted) {
        materialsElement("document-file").value = "";

        showUploadError("");

        renderSelectedDocument();
        renderDocuments();

        loadDocuments(false);
    }
});