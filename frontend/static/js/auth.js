const API = {
    register: "/auth/register",
    verifyEmail: "/auth/verify-email",
    resendVerification: "/auth/resend-verification",
    login: "/auth/login"
};

const NSU_DOMAIN = /^([a-z0-9-]+\.)*nsu\.ru$/i;
const RESEND_COOLDOWN = 60;
const RESEND_STORAGE_KEY = "verification_resend_cooldown";

let authRequestPending = false;
let resendTimer = null;


/* Валидация */

function getFieldError(field) {
    const value = field.name === "password"
        ? field.value
        : field.value.trim();

    const emptyMessages = {
        email: "Введите электронную почту.",
        password: "Введите пароль.",
        first_name: "Введите имя.",
        last_name: "Введите фамилию.",
        token: "Введите код подтверждения."
    };

    if (field.required && !value) {
        return emptyMessages[field.name] || "Заполните это поле.";
    }

    if (field.name === "email" && value) {
        if (field.validity.typeMismatch) {
            return "Введите корректный адрес электронной почты.";
        }

        if (!NSU_DOMAIN.test(value.split("@").pop())) {
            return "Используйте университетскую почту НГУ.";
        }
    }

    if (
        ["first_name", "last_name"].includes(field.name) &&
        Array.from(value).length > 100
    ) {
        return "Допустимо не более 100 символов.";
    }

    if (
        field.name === "password" &&
        field.form.id === "register-form"
    ) {
        const length = Array.from(value).length;

        if (length < 8) {
            return "Пароль должен содержать не менее 8 символов.";
        }

        if (length > 128) {
            return "Пароль должен содержать не более 128 символов.";
        }
    }

    return field.validity.valid
        ? ""
        : "Проверьте значение этого поля.";
}


function setFieldError(field, message) {
    const container = field.closest(".form-field");

    if (!container) {
        return;
    }

    const id = `${field.id}-validation-error`;

    let error = document.getElementById(id);

    const descriptions = (
        field.getAttribute("aria-describedby") || ""
    )
        .split(/\s+/)
        .filter(item => item && item !== id);

    if (message) {
        if (!error) {
            error = document.createElement("p");

            error.id = id;
            error.className = "field-validation-error";

            error.setAttribute("role", "alert");

            container.append(error);
        }

        error.textContent = message;

        field.setAttribute("aria-invalid", "true");

        descriptions.push(id);

    } else {
        error?.remove();

        field.removeAttribute("aria-invalid");
    }

    if (descriptions.length) {
        field.setAttribute(
            "aria-describedby",
            descriptions.join(" ")
        );
    } else {
        field.removeAttribute("aria-describedby");
    }
}


function getFormFields(form) {
    return Array.from(
        form.querySelectorAll("input, select, textarea")
    ).filter(field =>
        field.willValidate &&
        !field.closest("[hidden]")
    );
}


function validateAuthForm(form) {
    let firstInvalid = null;

    for (const field of getFormFields(form)) {
        const message = getFieldError(field);

        setFieldError(field, message);

        if (message && !firstInvalid) {
            firstInvalid = field;
        }
    }

    firstInvalid?.focus();

    return !firstInvalid;
}


function getAuthEmail(form) {
    const email = form.elements.email.value
        .trim()
        .toLowerCase();

    if (
        !email.includes("@") ||
        !NSU_DOMAIN.test(email.split("@").pop())
    ) {
        throw new Error(
            "Используйте университетскую почту НГУ."
        );
    }

    return email;
}


/* API */

function getErrorMessage(data, fallback) {
    const code = data?.error?.code;

    if (code === "invalid_token") {
        return "Код подтверждения недействителен или истёк.";
    }

    if (code === "email_taken") {
        return "Пользователь с такой почтой уже существует. Попробуйте войти в систему.";
    }

    if (code === "already_verified") {
        return "Почта уже подтверждена. Войдите в систему.";
    }

    if (typeof data?.error?.message === "string") {
        return data.error.message;
    }

    if (Array.isArray(data?.detail)) {
        return "Проверьте правильность заполнения полей.";
    }

    return fallback;
}


async function postAuth(url, body, fallback) {
    let response;

    try {
        response = await fetch(url, {
            method: "POST",

            headers: {
                "Content-Type": "application/json"
            },

            body: JSON.stringify(body),

            cache: "no-store"
        });

    } catch {
        throw new Error(
            "Не удалось подключиться к серверу. Попробуйте ещё раз."
        );
    }

    const data = await response.json().catch(() => null);

    if (!response.ok) {
        throw Object.assign(
            new Error(
                response.status >= 500
                    ? "Ошибка сервера. Попробуйте позже."
                    : getErrorMessage(data, fallback)
            ),

            {
                code: data?.error?.code,
                status: response.status
            }
        );
    }

    if (!data || typeof data !== "object") {
        throw new Error(
            "Сервер вернул некорректный ответ."
        );
    }

    return data;
}


/* Сессия */

function saveAuthenticatedUser(data) {
    const user = data.user;

    if (
        typeof data.access_token !== "string" ||
        !data.access_token.trim() ||
        String(data.token_type).toLowerCase() !== "bearer" ||
        !Number.isSafeInteger(user?.id) ||
        user.id <= 0 ||
        !["teacher", "student"].includes(user.role) ||
        typeof user.email !== "string" ||
        typeof user.first_name !== "string" ||
        typeof user.last_name !== "string"
    ) {
        throw new Error(
            "Сервер вернул некорректные данные пользователя."
        );
    }

    localStorage.setItem("token_type", data.token_type);
    localStorage.setItem("user_id", String(user.id));
    localStorage.setItem("user_role", user.role);
    localStorage.setItem("user_email", user.email);
    localStorage.setItem("user_first_name", user.first_name);
    localStorage.setItem("user_last_name", user.last_name);
    localStorage.setItem("access_token", data.access_token);
}


/* Состояния форм */

function setAuthStatus(id, message) {
    const element = document.getElementById(id);

    if (element) {
        element.textContent = message;
        element.hidden = !message;
    }
}


function showAuthError(form, error) {
    const fieldName = {
        invalid_token: "token",
        invalid_domain: "email",
        email_taken: "email"
    }[error.code];

    const field = fieldName
        ? form.elements[fieldName]
        : null;

    const message = error.message ||
        "Не удалось выполнить запрос.";

    if (field && getFormFields(form).includes(field)) {
        setFieldError(field, message);

        field.focus();

    } else {
        setAuthStatus(
            form.id === "resend-form"
                ? "resend-error"
                : "form-error",

            message
        );
    }
}


async function runAuthAction(form, loadingText, action) {
    if (authRequestPending) {
        return;
    }

    setAuthStatus("form-error", "");
    setAuthStatus("resend-error", "");
    setAuthStatus("resend-status", "");

    if (!validateAuthForm(form)) {
        return;
    }

    authRequestPending = true;

    const button = form.querySelector(
        'button[type="submit"]'
    );

    const originalText = button.textContent;

    const buttons = Array.from(
        document.querySelectorAll(
            '.auth-form button[type="submit"], #resend-button'
        )
    );

    const disabledStates = buttons.map(
        item => item.disabled
    );

    buttons.forEach(item => {
        item.disabled = true;
    });

    button.textContent = loadingText;

    form.setAttribute("aria-busy", "true");

    let navigating = false;

    try {
        navigating = await action() === true;

    } catch (error) {
        showAuthError(form, error);

    } finally {
        if (!navigating) {
            buttons.forEach((item, index) => {
                item.disabled = disabledStates[index];
            });

            button.textContent = originalText;

            form.removeAttribute("aria-busy");

            authRequestPending = false;

            updateResendButton();
        }
    }
}


/* Таймер повторной отправки */

function getResendDeadline(email) {
    try {
        const data = JSON.parse(
            sessionStorage.getItem(RESEND_STORAGE_KEY)
        );

        return data?.email === email &&
            Number.isFinite(data.deadline)
                ? data.deadline
                : 0;

    } catch {
        return 0;
    }
}


function getResendRemaining(email) {
    return Math.max(
        0,

        Math.ceil(
            (getResendDeadline(email) - Date.now()) / 1000
        )
    );
}


function startResendCooldown(email) {
    sessionStorage.setItem(
        RESEND_STORAGE_KEY,

        JSON.stringify({
            email,

            deadline:
                Date.now() + RESEND_COOLDOWN * 1000
        })
    );

    updateResendButton();
}


function formatResendTime(seconds) {
    return [
        Math.floor(seconds / 60),
        seconds % 60
    ]
        .map(value => String(value).padStart(2, "0"))
        .join(":");
}


function updateResendButton() {
    const button = document.getElementById(
        "resend-button"
    );

    const form = document.getElementById(
        "resend-form"
    );

    if (!button || !form || authRequestPending) {
        return;
    }

    const email = form.elements.email.value
        .trim()
        .toLowerCase();

    const remaining = getResendRemaining(email);

    button.disabled = remaining > 0;

    button.textContent = remaining > 0
        ? `Отправить повторно через ${formatResendTime(remaining)}`
        : "Отправить код повторно";
}


function startResendTimer() {
    if (resendTimer !== null) {
        clearInterval(resendTimer);
    }

    updateResendButton();

    resendTimer = setInterval(
        updateResendButton,
        1000
    );
}


/* Адрес подтверждения */

function setVerificationEmail(email) {
    const address = document.getElementById(
        "verify-email-address"
    );

    const description = document.getElementById(
        "verify-description-text"
    );

    const field = document.getElementById(
        "resend-email-field"
    );

    const form = document.getElementById(
        "resend-form"
    );

    if (!address || !description || !field || !form) {
        return;
    }

    setFieldError(form.elements.email, "");

    form.elements.email.value = email;
    form.elements.email.readOnly = Boolean(email);

    field.hidden = Boolean(email);

    address.textContent = email;
    address.hidden = !email;

    description.textContent = email
        ? "Введите код подтверждения из письма, отправленного на почту"
        : "Введите код подтверждения из письма, отправленного на вашу университетскую почту.";

    updateResendButton();
}


/* Вход */

async function handleLogin(form) {
    return runAuthAction(form, "Вход...", async () => {
        const email = getAuthEmail(form);

        let data;

        try {
            data = await postAuth(
                API.login,

                {
                    email,
                    password: form.elements.password.value
                },

                "Не удалось войти в систему."
            );

        } catch (error) {
            if (error.code === "email_not_verified") {
                sessionStorage.setItem(
                    "pending_email",
                    email
                );

                form.elements.password.value = "";

                window.location.replace(
                    "verify-email.html"
                );

                return true;
            }

            throw error;
        }

        saveAuthenticatedUser(data);

        sessionStorage.removeItem("pending_email");
        sessionStorage.removeItem(RESEND_STORAGE_KEY);

        form.elements.password.value = "";

        window.location.replace("courses.html");

        return true;
    });
}


/* Регистрация */

async function handleRegister(form) {
    return runAuthAction(form, "Регистрация...", async () => {
        const email = getAuthEmail(form);

        const data = await postAuth(
            API.register,

            {
                email,
                password: form.elements.password.value,
                first_name: form.elements.first_name.value.trim(),
                last_name: form.elements.last_name.value.trim()
            },

            "Не удалось зарегистрироваться."
        );

        if (data.status !== "pending_verification") {
            throw new Error(
                "Сервер вернул некорректный статус регистрации."
            );
        }

        sessionStorage.setItem(
            "pending_email",
            email
        );

        sessionStorage.removeItem(
            RESEND_STORAGE_KEY
        );

        form.elements.password.value = "";

        window.location.replace("verify-email.html");

        return true;
    });
}


/* Подтверждение почты */

async function handleVerifyEmail(form) {
    return runAuthAction(form, "Подтверждение...", async () => {
        const data = await postAuth(
            API.verifyEmail,

            {
                token: form.elements.token.value.trim()
            },

            "Не удалось подтвердить почту."
        );

        if (data.status !== "verified") {
            throw new Error(
                "Сервер не подтвердил успешную верификацию."
            );
        }

        sessionStorage.removeItem(
            RESEND_STORAGE_KEY
        );

        form.elements.token.value = "";

        window.location.replace(
            "login.html?verified=1"
        );

        return true;
    });
}


/* Повторная отправка кода */

async function handleResendVerification(form) {
    return runAuthAction(form, "Отправка...", async () => {
        const email = getAuthEmail(form);

        const remaining = getResendRemaining(email);

        if (remaining > 0) {
            throw new Error(
                `Повторная отправка доступна через ${formatResendTime(remaining)}.`
            );
        }

        let data;

        try {
            data = await postAuth(
                API.resendVerification,

                {
                    email
                },

                "Не удалось отправить код повторно."
            );

        } catch (error) {
            if (
                error.status === 429 &&
                error.message.includes("60 секунд")
            ) {
                startResendCooldown(email);

                throw new Error(
                    "Повторная отправка пока недоступна."
                );
            }

            throw error;
        }

        if (data.status !== "pending_verification") {
            throw new Error(
                "Сервер вернул некорректный статус."
            );
        }

        sessionStorage.setItem(
            "pending_email",
            email
        );

        setVerificationEmail(email);

        startResendCooldown(email);

        const codeResent =
            data.message === "Код отправлен повторно";

        const tokenInput = document.getElementById(
            "token"
        );

        if (tokenInput) {
            if (codeResent) {
                tokenInput.value = "";

                setFieldError(tokenInput, "");
            }

            tokenInput.focus();
        }

        setAuthStatus(
            "resend-status",

            codeResent
                ? "Новый код отправлен. Проверьте почту."
                : "Запрос принят. Проверьте почту."
        );
    });
}


/* Инициализация */

document.addEventListener("DOMContentLoaded", () => {
    sessionStorage.removeItem("pending_password");

    const forms = {
        "login-form": handleLogin,
        "register-form": handleRegister,
        "verify-form": handleVerifyEmail,
        "resend-form": handleResendVerification
    };

    for (const [id, handler] of Object.entries(forms)) {
        const form = document.getElementById(id);

        if (!form) {
            continue;
        }

        form.noValidate = true;

        form.addEventListener("submit", event => {
            event.preventDefault();

            handler(form);
        });

        form.addEventListener("input", event => {
            const field = event.target;

            if (field.getAttribute("aria-invalid") === "true") {
                setFieldError(
                    field,
                    getFieldError(field)
                );
            }
        });
    }

    const loginForm = document.getElementById(
        "login-form"
    );

    const resendForm = document.getElementById(
        "resend-form"
    );

    const email =
        sessionStorage.getItem("pending_email") || "";

    if (resendForm) {
        setVerificationEmail(email);

        resendForm.elements.email.addEventListener(
            "input",
            updateResendButton
        );

        startResendTimer();
    }

    if (loginForm) {
        if (email) {
            loginForm.elements.email.value = email;
        }

        const verified = new URLSearchParams(
            window.location.search
        ).get("verified");

        if (verified === "1") {
            const description = document.querySelector(
                ".auth-description"
            );

            if (description) {
                description.textContent =
                    "Почта подтверждена. Войдите в свою учётную запись.";
            }
        }
    }
});