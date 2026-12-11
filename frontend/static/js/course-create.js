(() => {
    "use strict";

    const $ = (id) => document.getElementById(id);

    let currentUser = null;
    let loading = false;
    let submitting = false;
    let createdCourseId = null;
    let files = [];
    let uploadingEntry = null;
    let creationUncertain = false;

    const maxFileSize = 20 * 1024 * 1024;
    const extensions = /\.(pdf|docx|txt)$/i;

    function redirectToLogin() {
        for (const key of [
            "access_token", "token_type", "user_id", "user_role",
            "user_email", "user_first_name", "user_last_name"
        ]) {
            localStorage.removeItem(key);
        }

        window.location.href = "login.html";
    }

    async function request(path, options = {}, allowEmpty = false) {
        const token = localStorage.getItem("access_token");

        if (!token) {
            redirectToLogin();
            throw new Error("Требуется авторизация.");
        }

        let response;

        try {
            response = await fetch(path, {
                ...options,
                headers: {
                    ...options.headers,
                    Authorization: `Bearer ${token}`
                }
            });
        } catch {
            const error = new Error(
                "Не удалось подключиться к серверу."
            );

            error.uncertain = true;
            throw error;
        }

        if (response.status === 401) {
            redirectToLogin();
            throw new Error("Сессия истекла.");
        }

        const data = await response.json().catch(() => null);

        if (!response.ok) {
            const details = Array.isArray(data?.detail)
                ? data.detail.map((item) => item.msg)
                    .filter(Boolean).join(". ")
                : data?.detail;

            const error = new Error(
                data?.error?.message ||
                (typeof details === "string" ? details : null) ||
                "Не удалось выполнить запрос."
            );

            error.uncertain = response.status >= 500;
            throw error;
        }

        if (data === null && !allowEmpty) {
            const error = new Error(
                "Некорректный ответ сервера."
            );

            error.uncertain = true;
            throw error;
        }

        return data;
    }

    function showError(message, retry = false) {
        $("course-create-error-message").textContent = message;
        $("course-create-error").hidden = !message;
        $("course-create-retry").hidden = !retry;
    }

    function showNameError(message) {
        const error = $("course-name-error");
        const input = $("course-name");

        error.textContent = message;
        error.hidden = !message;

        input.setAttribute(
            "aria-invalid",
            String(Boolean(message))
        );
    }

    function formatSize(size) {
        if (size < 1024) {
            return `${size} Б`;
        }

        if (size < 1024 * 1024) {
            return `${(size / 1024).toFixed(1)} КБ`;
        }

        return `${(size / (1024 * 1024)).toFixed(1)} МБ`;
    }

    function showFileError(message) {
        const element = $("course-file-error");

        element.textContent = message;
        element.hidden = !message;
    }

    function renderFiles() {
        const list = $("course-file-list");
        const scrollTop = list.scrollTop;

        list.replaceChildren();
        list.hidden = files.length === 0;

        $("course-file-summary").hidden = files.length === 0;

        $("course-file-count").textContent =
            `Выбрано файлов: ${files.length}`;

        $("course-file-total").textContent = formatSize(
            files.reduce((total, entry) => total + entry.file.size, 0)
        );

        for (const entry of files) {
            const item = document.createElement("li");
            const info = document.createElement("div");

            const name = document.createElement("strong");
            name.textContent = entry.file.name;

            const size = document.createElement("small");
            size.textContent = formatSize(entry.file.size);

            info.append(name, size);

            if (entry.error) {
                const message = document.createElement("small");

                message.className = "course-file-failure";
                message.textContent = entry.error;

                info.append(message);
            }

            const remove = document.createElement("button");

            remove.type = "button";
            remove.className = "course-file-remove";
            remove.textContent = "×";

            remove.setAttribute(
                "aria-label",
                `Убрать ${entry.file.name}`
            );

            remove.disabled =
                submitting ||
                createdCourseId !== null ||
                creationUncertain;

            remove.addEventListener("click", () => {
                files = files.filter(
                    (candidate) => candidate !== entry
                );

                showFileError("");
                renderFiles();
            });

            item.append(info);

            if (createdCourseId !== null || submitting) {
                const status = document.createElement("span");

                status.className =
                    `course-file-state ${entry.status}`;

                status.textContent = {
                    pending: "Ожидает",
                    uploading: "Загружается",
                    uploaded: "Загружен",
                    failed: "Ошибка загрузки",
                    uncertain: "Не подтверждён"
                }[entry.status];

                item.append(status);
            } else {
                item.append(remove);
            }

            list.append(item);
        }

        list.scrollTop = scrollTop;
    }

    function addFiles(incoming) {
        if (
            loading ||
            submitting ||
            !currentUser ||
            createdCourseId !== null ||
            creationUncertain
        ) return;

        const errors = [];

        for (const file of incoming) {
            if (!extensions.test(file.name)) {
                errors.push(
                    `${file.name}: поддерживаются только PDF, DOCX и TXT.`
                );
            } else if (file.size === 0) {
                errors.push(`${file.name}: файл пустой.`);
            } else if (file.size > maxFileSize) {
                errors.push(
                    `${file.name}: максимальный размер — 20 МБ.`
                );
            } else if (!files.some(({ file: existing }) =>
                existing.name === file.name &&
                existing.size === file.size &&
                existing.lastModified === file.lastModified
            )) {
                files.push({
                    file,
                    error: "",
                    uncertain: false,
                    status: "pending"
                });
            }
        }

        showFileError(errors.join("\n"));
        renderFiles();
    }

    function render() {
        const busy = loading || submitting;
        const created = createdCourseId !== null;
        const disabled = busy || !currentUser || creationUncertain;

        $("course-create-fields").disabled =
            disabled || created;

        $("course-submit").disabled =
            disabled ||
            (created && !files.some(entry =>
                entry.status === "failed" ||
                entry.status === "pending"
            ));

        $("course-submit").textContent = submitting
            ? (created
                ? "Загрузка материалов…"
                : "Создание курса…")
            : (created
                ? "Повторить загрузку"
                : "Создать курс");

        const cancel = $("course-cancel");

        cancel.textContent = created || creationUncertain
            ? "К моим курсам"
            : "Отмена";

        cancel.setAttribute(
            "aria-disabled",
            String(submitting)
        );

        $("course-create-form").setAttribute(
            "aria-busy",
            String(busy)
        );

        $("course-create-status").textContent = loading
            ? "Загрузка данных…"
            : "";

        const status = $("course-upload-status");

        const uploaded = files.filter(
            entry => entry.status === "uploaded"
        ).length;

        status.hidden = !submitting && !created;

        status.classList.toggle("busy", submitting);

        status.textContent = !created
            ? (submitting ? "Создание курса…" : "")
            : (files.length
                ? `Загружено ${uploaded} из ${files.length} файлов`
                : "Курс создан.");

        if (uploadingEntry) {
            status.textContent +=
                ` · ${uploadingEntry.file.name}`;
        }

        renderFiles();
    }

    async function uploadFiles() {
        const pending = files.filter(entry =>
            entry.status === "pending" ||
            entry.status === "failed"
        );

        for (const entry of pending) {
            entry.status = "uploading";
            entry.error = "";
            uploadingEntry = entry;

            render();

            const body = new FormData();
            body.append("file", entry.file);

            try {
                await request(
                    `/spaces/${encodeURIComponent(createdCourseId)}/documents`,
                    {
                        method: "POST",
                        body
                    },
                    true
                );

                entry.status = "uploaded";
            } catch (error) {
                entry.uncertain = Boolean(error.uncertain);

                entry.status = entry.uncertain
                    ? "uncertain"
                    : "failed";

                entry.error =
                    error.message || "Не удалось загрузить документ.";

                if (entry.uncertain) {
                    entry.error +=
                        " Проверьте наличие файла в материалах курса.";
                }

                if (!localStorage.getItem("access_token")) {
                    break;
                }
            } finally {
                uploadingEntry = null;
                render();
            }
        }

        if (files.every(entry => entry.status === "uploaded")) {
            window.location.replace("my-courses.html");
            return true;
        }

        const uncertain = files.some(
            entry => entry.status === "uncertain"
        );

        showError(uncertain
            ? "Курс создан. Для некоторых файлов результат загрузки неизвестен. Проверьте их в материалах курса перед повторной загрузкой."
            : "Курс создан, но не все материалы загружены. Повторите загрузку или перейдите к своим курсам."
        );

        return false;
    }

    async function loadCurrentUser() {
        if (loading || submitting) return;

        loading = true;
        currentUser = null;

        showError("");
        render();

        try {
            const user = await request("/auth/me");

            if (
                !Number.isInteger(user?.id) ||
                !["student", "teacher"].includes(user.role)
            ) {
                throw new Error(
                    "Не удалось определить пользователя или его роль."
                );
            }

            currentUser = user;

            for (const field of [
                "id", "role", "email", "first_name", "last_name"
            ]) {
                localStorage.setItem(
                    `user_${field}`,
                    String(user[field] ?? "")
                );
            }

            const teacher = user.role === "teacher";
            const publicOption = $("public-option");

            publicOption.hidden = !teacher;
            publicOption.querySelector("input").disabled = !teacher;

            if (!teacher) {
                $("course-create-form")
                    .elements.access_mode.value = "private";
            }
        } catch (error) {
            showError(
                error.message ||
                "Не удалось загрузить данные пользователя.",
                true
            );
        } finally {
            loading = false;
            render();
        }
    }

    async function handleSubmit(event) {
        event.preventDefault();

        if (
            loading ||
            submitting ||
            !currentUser ||
            creationUncertain
        ) return;

        showError("");

        if (createdCourseId !== null) {
            submitting = true;
            render();

            if (!await uploadFiles()) {
                submitting = false;
                render();
            }

            return;
        }

        const form = event.currentTarget;

        const name =
            form.elements.namedItem("name").value.trim();

        const faculty =
            form.elements.namedItem("faculty").value.trim();

        const accessMode =
            form.elements.access_mode.value;

        showNameError("");

        if (!name) {
            showNameError("Введите название курса.");
            $("course-name").focus();
            return;
        }

        if (name.length > 200) {
            showNameError(
                "Название курса не должно превышать 200 символов."
            );

            $("course-name").focus();
            return;
        }

        if (faculty.length > 200) {
            showError(
                "Название факультета не должно превышать 200 символов."
            );

            $("course-faculty").focus();
            return;
        }

        if (
            !["private", "public"].includes(accessMode) ||
            (accessMode === "public" && currentUser.role !== "teacher")
        ) {
            showError("Выбранный режим доступа недоступен.");
            return;
        }

        submitting = true;
        render();

        let navigating = false;

        try {
            const data = await request("/spaces", {
                method: "POST",
                headers: {
                    "Content-Type": "application/json"
                },
                body: JSON.stringify({
                    name,
                    faculty,
                    owner_id: currentUser.id,
                    access_mode: accessMode
                })
            });

            if (!Number.isInteger(data?.id)) {
                const error = new Error(
                    "Сервер не вернул ID курса."
                );

                error.uncertain = true;
                throw error;
            }

            createdCourseId = data.id;

            showFileError("");

            navigating = await uploadFiles();

        } catch (error) {
            if (createdCourseId !== null) {
                showError(
                    "Курс создан, но загрузка материалов прервана. Проверьте материалы курса."
                );
            } else if (error.uncertain) {
                creationUncertain = true;

                showError(
                    `${error.message} Проверьте раздел «Мои курсы» перед повторным созданием.`
                );
            } else {
                showError(
                    error.message || "Не удалось создать курс."
                );
            }
        } finally {
            if (!navigating) {
                submitting = false;
                render();
            }
        }
    }

    document.addEventListener("DOMContentLoaded", () => {
        $("course-create-form").addEventListener(
            "submit",
            handleSubmit
        );

        $("course-create-retry").addEventListener(
            "click",
            loadCurrentUser
        );

        $("course-name").addEventListener("input", () => {
            const name = $("course-name").value.trim();

            if (name && name.length <= 200) {
                showNameError("");
            }
        });

        const input = $("course-files");
        const zone = $("course-file-zone");

        zone.addEventListener("click", () => input.click());

        input.addEventListener("change", () => {
            addFiles(input.files);
            input.value = "";
        });

        zone.addEventListener("dragover", event => {
            event.preventDefault();

            if (!zone.matches(":disabled")) {
                zone.classList.add("drag-active");
            }
        });

        zone.addEventListener("dragleave", () => {
            zone.classList.remove("drag-active");
        });

        zone.addEventListener("drop", event => {
            event.preventDefault();

            zone.classList.remove("drag-active");

            addFiles(event.dataTransfer?.files || []);
        });

        $("course-cancel").addEventListener("click", event => {
            if (submitting) {
                event.preventDefault();
            }
        });

        document.querySelectorAll(".sidebar a, .course-back")
            .forEach(link => {
                link.addEventListener("click", event => {
                    if (submitting) {
                        event.preventDefault();
                    }
                });
            });

        loadCurrentUser();
    });
})();
