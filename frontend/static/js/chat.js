
const CHAT_API = {
    ask(spaceId) {
        return `/spaces/${encodeURIComponent(spaceId)}/ask`;
    }
};


let chatSending = false;


let chatReady = false;

/* Состояние */

function showChatError(message) {
    const error = document.getElementById("chat-error");

    if (error) {
        error.textContent = message;
    }
}


function clearChatError() {
    showChatError("");
}


function hideChatEmptyState() {
    const empty = document.getElementById("chat-empty");

    if (empty) {
        empty.hidden = true;
    }
}


function setChatLoading(loading) {
    const indicator = document.getElementById("chat-loading");

    chatSending = loading;

    if (indicator) {
        indicator.hidden = !loading;
    }

    updateChatSubmitState();

    if (loading) {
        scrollChatToBottom();
    }
}


function updateChatSubmitState() {
    const textarea = document.getElementById("chat-question");
    const button = document.getElementById("chat-submit");

    if (!textarea || !button) {
        return;
    }

    button.disabled =
        !chatReady || chatSending ||
        !textarea.value.trim();
}


/* Поле вопроса */

function resizeChatTextarea() {
    const textarea = document.getElementById("chat-question");

    if (!textarea) {
        return;
    }

    textarea.style.height = "auto";

    textarea.style.height =
        `${Math.min(textarea.scrollHeight, 150)}px`;
}


/* Сообщения */

function scrollChatToBottom() {
    const messages = document.getElementById("chat-messages");

    if (!messages) {
        return;
    }

    messages.scrollTop = messages.scrollHeight;
}


function createUserMessage(question) {
    const message = document.createElement("article");

    message.className = "chat-message chat-message-user";

    const body = document.createElement("div");

    body.className = "chat-message-body";
    body.textContent = question;

    message.append(body);

    return message;
}


function sourceButton(source, text, className) {
    const button = document.createElement("button");
    button.type = "button";
    button.className = className;
    button.textContent = text;
    button.title = "Открыть источник — " + (source.source_name || "Документ");
    button.disabled = !source.document_id;
    button.addEventListener("click", () => openSourcePreview(source, button));
    return button;
}

function createSourceGroup(source) {
    const group = document.createElement("div");
    group.className = "chat-source-group";
    const name = source.source_name || "Документ";
    const ref = source.ref ? "[" + source.ref + "] " : "";
    const caption = [ref + name, CourseFiles.reference(source)].filter(Boolean).join(" · ");
    group.append(sourceButton(source, caption, "chat-source"));

    const additional = Array.isArray(source.supporting_quotes) ? source.supporting_quotes : [];
    for (const part of [source, ...additional]) {
        if (typeof part?.quote !== "string" || !part.quote.trim()) continue;
        const quote = document.createElement("blockquote");
        quote.className = "chat-source-quote";
        const selected = {
            ...source, quote: part.quote,
            quote_start_char: part.quote_start_char, quote_end_char: part.quote_end_char
        };
        quote.append(sourceButton(selected, part.quote, "chat-quote-button"));
        group.append(quote);
    }
    return group;
}

function appendAnswer(element, text, sources) {
    // Маркеры локальны для ответа. Не интерпретируем текст модели как HTML.
    const byRef = new Map(sources.map(source => [source.ref, source]));
    for (const part of text.split(/(\[S\d+\])/g)) {
        const source = /^\[S\d+\]$/.test(part) && byRef.get(part.slice(1, -1));
        element.append(source ? sourceButton(source, part, "chat-citation") : part);
    }
}


function createAssistantMessage(data) {
    const message = document.createElement("article");

    message.className = "chat-message chat-message-assistant";

    if (!data.found) {
        message.classList.add("chat-message-not-found");
    }

    const avatar = document.createElement("div");

    avatar.className = "chat-assistant-avatar";
    avatar.textContent = "AI";

    const body = document.createElement("div");

    body.className = "chat-message-body";

    const answer = document.createElement("div");

    answer.className = "chat-answer";

    const references = data.found && Array.isArray(data.sources)
        ? data.sources.filter(source => source && typeof source === "object") : [];
    appendAnswer(answer, data.answer ||
        "В материалах курса недостаточно информации для ответа.", references);
    body.append(answer);

    if (references.length) {
        const sources = document.createElement("div");

        sources.className = "chat-sources";

        references.forEach((source) => {
            sources.append(createSourceGroup(source));
        });

        body.append(sources);
    }

    message.append(avatar, body);

    return message;
}


function appendChatMessage(element) {
    const messages = document.getElementById("chat-messages");
    const loading = document.getElementById("chat-loading");

    if (!messages) {
        return;
    }

    if (loading && loading.parentElement === messages) {
        messages.insertBefore(element, loading);
    } else {
        messages.append(element);
    }

    scrollChatToBottom();
}


/* Отправка вопроса */

async function sendChatQuestion(question) {
    const spaceId = getSpaceId();
    clearChatError();
    hideChatEmptyState();

    appendChatMessage(createUserMessage(question));

    setChatLoading(true);

    try {
        const data = await NsuApi.request(CHAT_API.ask(spaceId), {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ question })
        });
        if (typeof data.found !== "boolean" || typeof data.answer !== "string" ||
            (data.found && !data.answer.trim())) {
            throw new Error("Сервер вернул неполный ответ. Попробуйте ещё раз.");
        }
        appendChatMessage(createAssistantMessage(data));
    } catch (error) {
        showChatError(error.message);
        const textarea = document.getElementById("chat-question");
        if (!textarea.value) {
            textarea.value = question;
            resizeChatTextarea();
        }
    } finally {
        setChatLoading(false);
    }
}


/* Инициализация */

function initChatPage() {
    const form = document.getElementById("chat-form");
    const textarea = document.getElementById("chat-question");

    if (!form || !textarea) {
        return;
    }

    textarea.addEventListener("input", () => {
        resizeChatTextarea();
        updateChatSubmitState();
        clearChatError();
    });

    textarea.addEventListener("keydown", (event) => {
        if (
            event.key === "Enter" &&
            !event.shiftKey &&
            !event.isComposing
        ) {
            event.preventDefault();

            if (
                !chatSending &&
                textarea.value.trim()
            ) {
                form.requestSubmit();
            }
        }
    });

    form.addEventListener("submit", (event) => {
        event.preventDefault();

        if (!chatReady || chatSending) {
            return;
        }

        const question = textarea.value.trim();

        if (!question) {
            return;
        }

        textarea.value = "";

        resizeChatTextarea();
        updateChatSubmitState();

        sendChatQuestion(question);
    });

    updateChatSubmitState();
    resizeChatTextarea();
}


document.addEventListener("DOMContentLoaded", initChatPage);

document.addEventListener("course:loaded", () => {
    chatReady = true;
    updateChatSubmitState();
});
