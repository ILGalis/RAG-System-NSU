const CourseFiles = (() => {
    const mb = 1024 * 1024;
    const maxSize = 20 * mb;
    const mime = {
        pdf: "application/pdf",
        docx: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
        txt: "text/plain"
    };

    const ext = name => /\.([^.]+)$/.exec(name)?.[1].toLowerCase() || "";
    const size = bytes => bytes < 1024 ? bytes + " Б" :
        bytes < mb ? +(bytes / 1024).toFixed(1) + " КБ" : +(bytes / mb).toFixed(1) + " МБ";

    function configure(input, hint) {
        const types = Object.keys(mime);
        input.accept = types.map(type => "." + type).join(",");
        hint.textContent = types.join(", ").toUpperCase() + " · до " + size(maxSize) + " на файл";
    }

    function validate(file) {
        const key = ext(file.name);
        if (!Object.hasOwn(mime, key)) return "Выберите PDF, DOCX или TXT.";
        if (!file.size) return "Файл пуст.";
        if (file.size > maxSize) return "Максимальный размер — " + size(maxSize) + ".";
        if (file.type && file.type !== "application/octet-stream" && file.type !== mime[key]) {
            return "Проверьте тип файла и его расширение.";
        }
        return "";
    }

    function append(body, file) {
        const type = mime[ext(file.name)];
        const data = file.type === type ? file : file.slice(0, file.size, type);
        body.append("file", data, file.name);
    }

    function path(id) {
        const space = getSpaceId();
        if (!/^[1-9]\d*$/.test(space) || (id != null && !/^[1-9]\d*$/.test(id))) {
            throw new Error("Не удалось определить курс или документ.");
        }
        return "/spaces/" + space + "/documents" + (id == null ? "" : "/" + id);
    }

    async function original(id, signal) {
        if (!id) throw new Error("Источник не содержит номера документа.");
        return NsuApi.request(path(id) + "/download", { signal }, { blob: true });
    }

    async function download(id, name, signal) {
        const blob = await original(id, signal);
        if (signal?.aborted) return;
        const url = URL.createObjectURL(blob);
        const link = document.createElement("a");
        link.href = url;
        link.download = (name || "document").split(/[\\/]/).pop();
        (document.querySelector("dialog[open]") || document.body).append(link);
        link.click();
        link.remove();
        setTimeout(() => URL.revokeObjectURL(url), 30000);
    }

    function reference(source) {
        const parts = [];
        const pages = pageNumbers(source);
        if (pages.length) {
            const label = source.reference_kind === "slide"
                ? (pages.length > 1 ? "Слайды " : "Слайд ") : "Стр. ";
            parts.push(label + pages.join(", "));
        }
        if (source.sheet_name) parts.push("Лист «" + source.sheet_name + "»");
        const { row_start: start, row_end: end } = source;
        if (Number.isSafeInteger(start) && start > 0) {
            parts.push(Number.isSafeInteger(end) && end > start
                ? "Строки " + start + "–" + end : "Строка " + start);
        }
        return parts.join(" · ");
    }

    function pageNumbers(source) {
        const pages = Array.isArray(source.page_numbers) ? source.page_numbers : [];
        return [...new Set(pages.filter(n => Number.isSafeInteger(n) && n > 0))];
    }

    return { configure, size, validate, append, path, original, download, reference, pageNumbers, ext };
})();
