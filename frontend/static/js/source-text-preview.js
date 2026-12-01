const WORD_LIBRARY_URL =
    "/static/vendor/mammoth/mammoth.browser.min.js?v=1.13.0";

const SANITIZER_LIBRARY_URL =
    "/static/vendor/dompurify/purify.min.js?v=3.5.0";

const libraryPromises = new Map();


/* Подключение библиотек */

function loadPreviewLibrary(url, name) {
    if (window[name]) {
        return Promise.resolve(window[name]);
    }

    if (!libraryPromises.has(name)) {
        const promise = new Promise((resolve, reject) => {
            const script = document.createElement("script");

            script.src = url;

            script.onload = () => {
                if (window[name]) {
                    resolve(window[name]);
                } else {
                    script.remove();

                    reject(
                        new Error(`Не удалось подключить ${name}.`)
                    );
                }
            };

            script.onerror = () => {
                script.remove();

                reject(
                    new Error(`Не удалось загрузить ${name}.`)
                );
            };

            document.head.append(script);

        }).catch(error => {
            libraryPromises.delete(name);

            throw error;
        });

        libraryPromises.set(name, promise);
    }

    return libraryPromises.get(name);
}


function checkPreviewAbort(signal) {
    if (signal?.aborted) {
        throw new DOMException("Aborted", "AbortError");
    }
}


/* Чтение DOCX */

async function readDocx(blob, signal) {
    const [mammoth, DOMPurify] = await Promise.all([
        loadPreviewLibrary(
            WORD_LIBRARY_URL,
            "mammoth"
        ),

        loadPreviewLibrary(
            SANITIZER_LIBRARY_URL,
            "DOMPurify"
        )
    ]);

    checkPreviewAbort(signal);

    const bytes = await blob.arrayBuffer();

    checkPreviewAbort(signal);

    const result = await mammoth.convertToHtml(
        { arrayBuffer: bytes },
        {
            externalFileAccess: false,
            includeEmbeddedStyleMap: false,

            styleMap: [
                "p[style-name='Title'] => h1:fresh",
                "p[style-name='Subtitle'] => p.subtitle:fresh",
                "p[style-name='Code'] => pre:fresh",
                "p[style-name='Quote'] => blockquote:fresh",
                "u => u"
            ],

            convertImage: mammoth.images.imgElement(
                async image => {
                    const allowedTypes = [
                        "image/png",
                        "image/jpeg",
                        "image/gif",
                        "image/webp"
                    ];

                    if (!allowedTypes.includes(image.contentType)) {
                        return { alt: "Изображение недоступно" };
                    }

                    const base64 = await image.read("base64");

                    return {
                        src: `data:${image.contentType};base64,${base64}`
                    };
                }
            )
        }
    );

    checkPreviewAbort(signal);

    const fragment = DOMPurify.sanitize(
        result.value,
        {
            RETURN_DOM_FRAGMENT: true,

            ALLOWED_TAGS: [
                "h1", "h2", "h3", "h4", "h5", "h6",
                "p", "div", "span",
                "strong", "b", "em", "i", "u",
                "s", "del", "sub", "sup",
                "ul", "ol", "li",
                "table", "thead", "tbody", "tfoot",
                "tr", "td", "th",
                "blockquote", "pre", "code",
                "br", "hr", "img", "a"
            ],

            ALLOWED_ATTR: [
                "src",
                "alt",
                "title",
                "colspan",
                "rowspan",
                "start"
            ],

            ALLOWED_URI_REGEXP:
                /^data:image\/(?:png|jpeg|gif|webp);base64,/i,

            ALLOW_DATA_ATTR: false,
            ALLOW_ARIA_ATTR: false
        }
    );

    const documentElement = document.createElement("article");

    documentElement.className = "source-word-document";

    documentElement.append(fragment);

    for (const image of documentElement.querySelectorAll("img")) {
        const src = image.getAttribute("src") || "";

        if (
            !/^data:image\/(?:png|jpeg|gif|webp);base64,/i.test(src)
        ) {
            image.remove();
        }
    }

    return createDocumentIndex(documentElement);
}


/* Чтение TXT */

async function readTxt(blob, signal) {
    const bytes = new Uint8Array(
        await blob.arrayBuffer()
    );

    checkPreviewAbort(signal);

    let text;

    try {
        text = new TextDecoder(
            "utf-8",
            { fatal: true }
        ).decode(bytes);

    } catch {
        const encoding = bytes.includes(0x98)
            ? "windows-1252"
            : "windows-1251";

        text = new TextDecoder(
            encoding
        ).decode(bytes);
    }

    const element = document.createElement("pre");

    element.className = "source-text-document";
    element.textContent = text.trim();

    return createDocumentIndex(element);
}


/* Индексация структуры документа */

function collectTextParts(node, skipLists = false) {
    if (node.nodeType === Node.TEXT_NODE) {
        return [{
            text: node.data,
            node,
            offset: 0
        }];
    }

    if (node.nodeType !== Node.ELEMENT_NODE) {
        return [];
    }

    if (node.tagName === "BR") {
        return [{
            text: "\n",
            node: null,
            offset: 0
        }];
    }

    if (
        skipLists &&
        ["UL", "OL"].includes(node.tagName)
    ) {
        return [];
    }

    return Array.from(node.childNodes).flatMap(
        child => collectTextParts(child, skipLists)
    );
}


function trimTextParts(parts) {
    const text = parts.map(part => part.text).join("");

    const start = text.length - text.trimStart().length;
    const end = text.trimEnd().length;

    let position = 0;

    const result = [];

    for (const part of parts) {
        const left = Math.max(
            0,
            start - position
        );

        const right = Math.min(
            part.text.length,
            end - position
        );

        if (right > left) {
            result.push({
                text: part.text.slice(left, right),
                node: part.node,
                offset: part.offset + left
            });
        }

        position += part.text.length;
    }

    return result;
}


function virtualText(text) {
    return {
        text,
        node: null,
        offset: 0
    };
}


function collectCellParts(cell) {
    const parts = [];

    let previousParagraph = false;

    for (const node of cell.childNodes) {
        const currentParagraph =
            node.nodeType === Node.ELEMENT_NODE &&
            ["P", "DIV", "PRE"].includes(node.tagName);

        if (currentParagraph && previousParagraph) {
            parts.push(virtualText(" / "));
        }

        parts.push(...collectTextParts(node));

        if (currentParagraph) {
            previousParagraph = true;
        }
    }

    return trimTextParts(parts).flatMap(part => {
        if (part.node === null && part.text === "\n") {
            return [virtualText(" / ")];
        }

        return [part];
    });
}


function createDocumentIndex(element) {
    const blocks = [];

    function addBlock(parts, keepEmpty = false) {
        const trimmed = trimTextParts(parts);

        if (trimmed.length || keepEmpty) {
            blocks.push(trimmed);
        }
    }

    function visit(node) {
        if (node.nodeType !== Node.ELEMENT_NODE) {
            addBlock(collectTextParts(node));

            return;
        }

        if (node.tagName === "TABLE") {
            const rows = Array.from(
                node.querySelectorAll("tr")
            ).filter(
                row => row.closest("table") === node
            );

            for (const row of rows) {
                const cells = Array.from(row.cells);
                const parts = [];

                cells.forEach((cell, index) => {
                    if (index > 0) {
                        parts.push(virtualText(" | "));
                    }

                    parts.push(...collectCellParts(cell));
                });

                addBlock(parts, true);
            }

            return;
        }

        if (["UL", "OL"].includes(node.tagName)) {
            for (const child of node.children) {
                visit(child);
            }

            return;
        }

        if (node.tagName === "LI") {
            addBlock(collectTextParts(node, true));

            for (const list of node.children) {
                if (["UL", "OL"].includes(list.tagName)) {
                    visit(list);
                }
            }

            return;
        }

        addBlock(collectTextParts(node));
    }

    if (element.tagName === "PRE") {
        addBlock(collectTextParts(element));

    } else {
        for (const child of element.childNodes) {
            visit(child);
        }
    }

    let position = 0;

    const textParts = [];
    const ranges = [];

    blocks.forEach((block, index) => {
        if (index > 0) {
            textParts.push("\n\n");
            position += 2;
        }

        for (const part of block) {
            const start = position;

            position += part.text.length;

            textParts.push(part.text);

            if (part.node) {
                ranges.push({
                    start,
                    end: position,
                    node: part.node,
                    offset: part.offset
                });
            }
        }
    });

    return {
        element,
        text: textParts.join(""),
        ranges
    };
}


export async function readSourceDocument(
    blob,
    format,
    signal
) {
    return format === "docx"
        ? readDocx(blob, signal)
        : readTxt(blob, signal);
}


export async function readSourceText(
    blob,
    format,
    signal
) {
    const result = await readSourceDocument(
        blob,
        format,
        signal
    );

    return result.text;
}


/* Поиск цитаты */

function normalizeQuote(text) {
    return text.trim().replace(/\s+/gu, " ");
}


function pythonOffsetToJs(text, offset) {
    if (
        !Number.isSafeInteger(offset) ||
        offset < 0
    ) {
        return null;
    }

    let count = 0;
    let index = 0;

    for (const character of text) {
        if (count === offset) {
            return index;
        }

        count++;
        index += character.length;
    }

    return count === offset ? index : null;
}


export function findQuoteRange(text, source) {
    const quote = typeof source.quote === "string"
        ? source.quote.trim()
        : "";

    if (!quote) {
        return { status: "none" };
    }

    const start = pythonOffsetToJs(
        text,
        source.quote_start_char
    );

    const end = pythonOffsetToJs(
        text,
        source.quote_end_char
    );

    if (
        start !== null &&
        end !== null &&
        end > start &&
        normalizeQuote(text.slice(start, end)) ===
        normalizeQuote(quote)
    ) {
        return {
            status: "found",
            start,
            end
        };
    }

    const pattern = quote.split(/\s+/u).map(part =>
        part.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")
    ).join("\\s+");

    const regex = new RegExp(pattern, "gu");

    const first = regex.exec(text);

    if (!first) {
        return { status: "missing" };
    }

    regex.lastIndex = first.index + 1;

    if (regex.exec(text)) {
        return { status: "ambiguous" };
    }

    return {
        status: "found",
        start: first.index,
        end: first.index + first[0].length
    };
}


/* Выделение цитаты */

function highlightDocumentRange(index, range) {
    const fragments = index.ranges.filter(part =>
        part.end > range.start &&
        part.start < range.end
    );

    let firstMark = null;

    for (const part of fragments.reverse()) {
        const start =
            part.offset +
            Math.max(range.start, part.start) -
            part.start;

        const end =
            part.offset +
            Math.min(range.end, part.end) -
            part.start;

        if (end <= start) {
            continue;
        }

        const node = part.node.splitText(start);

        node.splitText(end - start);

        const mark = document.createElement("mark");

        mark.className = "source-quote-highlight";

        node.replaceWith(mark);

        mark.append(node);

        firstMark = mark;
    }

    return firstMark;
}


/* Отображение документа */

export function renderSourceText(
    content,
    index,
    source
) {
    if (typeof index === "string") {
        const element = document.createElement("pre");

        element.className = "source-text-document";
        element.textContent = index;

        index = createDocumentIndex(element);
    }

    const range = findQuoteRange(
        index.text,
        source
    );

    const mark = range.status === "found"
        ? highlightDocumentRange(index, range)
        : null;

    content.replaceChildren(index.element);

    content.scrollTop = 0;

    if (mark) {
        const scrollToQuote = () => {
            if (!content.contains(mark)) {
                return;
            }

            content.scrollTop = Math.max(
                0,

                mark.getBoundingClientRect().top -
                content.getBoundingClientRect().top +
                content.scrollTop -
                content.clientHeight / 3
            );
        };

        scrollToQuote();

        const images = Array.from(
            index.element.querySelectorAll("img")
        );

        if (images.length) {
            Promise.allSettled(
                images.map(image => image.decode())
            ).then(scrollToQuote);
        }
    }

    if (range.status === "found" && !mark) {
        return "missing";
    }

    return range.status;
}