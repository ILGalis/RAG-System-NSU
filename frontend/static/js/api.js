// Ответы FastAPI. В сообщениях не показываем содержимое запроса, код или трассировку.
const NsuApi = (() => {
    const messages = {
        invalid_credentials: "Неверная почта или пароль.",
        invalid_password: "Неверный пароль.",
        invalid_domain: "Используйте университетскую почту НГУ.",
        email_taken: "Эта почта уже зарегистрирована. Попробуйте войти.",
        email_not_verified: "Подтвердите почту в той вкладке, где вы начали регистрацию.",
        invalid_token: "Код подтверждения недействителен или истёк.",
        invalid_registration: "Регистрация истекла. Зарегистрируйтесь заново.",
        already_verified: "Почта уже подтверждена. Войдите в систему.",
        too_many_attempts: "Превышено число попыток ввода кода.",
        public_requires_teacher: "Публичный курс может создать только преподаватель.",
        access_denied: "У вас нет доступа к курсу.",
        not_owner: "Это действие доступно только владельцу курса.",
        space_not_found: "Курс удалён или больше недоступен.",
        cannot_remove_owner: "Нельзя исключить владельца курса.",
        member_not_found: "Пользователь уже не состоит в курсе.",
        invitation_not_found: "Приглашение больше недоступно.",
        invalid_invitation: "Код недействителен, использован или истёк.",
        already_member: "Вы уже состоите в этом курсе.",
        invalid_file_name: "Проверьте имя файла.",
        invalid_file_type: "Этот формат пока не поддерживается.",
        invalid_mime_type: "Проверьте тип файла и его расширение.",
        invalid_file_content: "Содержимое файла не соответствует формату.",
        empty_file: "Нельзя загрузить пустой файл.",
        document_not_found: "Документ удалён или больше недоступен.",
        document_file_missing: "Оригинал отсутствует в хранилище. Обратитесь к владельцу курса.",
        invalid_input: "Проверьте текст вопроса.",
        rate_limited: "Сервис ответов занят. Попробуйте позже.",
        generation_timeout: "Время ожидания ответа истекло. Повторите вопрос.",
        generation_failed: "Не удалось сформировать ответ. Повторите вопрос позже.",
        retrieval_failed: "Поиск по материалам временно недоступен.",
        embedding_failed: "Не удалось обработать вопрос. Попробуйте позже.",
        rag_failed: "AI-помощник временно недоступен."
    };

    function message(status, data, fallback) {
        const code = data?.error?.code;
        if (status === 408) return "Время ожидания истекло. Проверьте результат операции.";
        if (status >= 500) return "Ошибка сервера. Попробуйте позже.";
        if (status === 429) {
            return data?.error?.message?.includes?.("60 секунд")
                ? "Подождите 60 секунд перед повторной попыткой."
                : "Слишком много запросов. Повторите попытку позже.";
        }
        if (Object.hasOwn(messages, code)) return messages[code];
        if (code === "file_too_large" || status === 413) return "Файл превышает допустимый размер.";
        if (status === 422 && Array.isArray(data?.detail)) {
            const labels = {
                name: "название курса", faculty: "факультет", first_name: "имя", last_name: "фамилию",
                password: "пароль", email: "почту", question: "вопрос", file: "файл",
                code: "код приглашения", token: "код подтверждения", ttl_hours: "срок действия",
                registration_id: "данные регистрации"
            };
            const fields = data.detail.map(item => item?.loc?.at?.(-1))
                .filter(key => Object.hasOwn(labels, key)).map(key => labels[key]);
            if (fields.length) return "Проверьте " + [...new Set(fields)].join(", ") + ".";
        }
        return ({
            400: "Проверьте введённые данные.", 401: "Сессия истекла. Войдите заново.",
            403: "Недостаточно прав для этого действия.", 404: "Запрошенные данные не найдены.",
            405: "Операция недоступна на сервере.", 409: "Данные изменились. Обновите страницу.",
            415: "Этот формат файла не поддерживается.", 422: "Проверьте заполнение полей."
        })[status] || fallback || "Не удалось выполнить запрос.";
    }

    function login() {
        for (const field of ["access_token", "token_type", "user_id", "user_role",
            "user_first_name", "user_last_name", "user_email"]) localStorage.removeItem(field);
        location.replace(location.pathname.includes("/course/") ? "../login.html" : "login.html");
    }

    async function request(path, options = {}, { anonymous = false, blob = false, fallback } = {}) {
        const token = localStorage.getItem("access_token");
        const headers = new Headers(options.headers);
        if (!anonymous) {
            if (!token) {
                login();
                throw new Error("Сначала войдите в систему.");
            }
            headers.set("Authorization", "Bearer " + token);
        }
        let response, data;
        try {
            response = await fetch(path, { ...options, headers, cache: "no-store" });
            if (response.status !== 204) {
                data = response.ok && blob ? await response.blob() : await response.json().catch(() => null);
            }
        } catch (error) {
            if (error.name === "AbortError") throw error;
            throw Object.assign(new Error("Нет связи с сервером. Проверьте подключение."), { uncertain: true });
        }
        if (!anonymous && token !== localStorage.getItem("access_token")) {
            throw new Error("Сессия изменилась. Обновите страницу.");
        }
        const status = response.status;
        if (!response.ok) {
            const code = data?.error?.code;
            if (!anonymous && status === 401 && code !== "invalid_password") login();
            const error = Object.assign(new Error(message(status, data, fallback)),
                { status, code, uncertain: status >= 500 || status === 408 });
            if (code === "space_not_found" || (code === "access_denied" && !path.endsWith("/members"))) {
                document.dispatchEvent(new CustomEvent("course:unavailable", { detail: error }));
            }
            throw error;
        }
        if (status === 204 && options.method === "DELETE") return null;
        if (data == null || typeof data !== "object" || options.method === "DELETE") {
            throw Object.assign(new Error("Не удалось подтвердить ответ сервера."), { uncertain: true });
        }
        return data;
    }
    return { request };
})();
