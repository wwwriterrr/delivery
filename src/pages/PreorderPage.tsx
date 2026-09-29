import { lazy, Suspense, useCallback, useEffect, useRef, useState } from "react";
import { useParams } from "react-router-dom";
import type { City, DeliveryPoint } from "../services/cdekApi";
import { fetchDeliveryPoints } from "../services/cdekApi";
import {
  CDEK_ENDPOINTS,
  BACKEND_URL,
  TOPUP_URL,
  MAX_BOOKS_PER_ORDER,
  BALANCE_RECHECK_DELAY_MS,
} from "../constants";
import { apiFetch, errorMessage, isAbortError } from "../services/http";
import { useSession } from "../hooks/useSession";
import { useBookInfo } from "../hooks/useBookInfo";
import { useDocumentTitle } from "../hooks/useDocumentTitle";
import { CitySearch } from "../components/CitySearch";
import { SelectedPoint } from "../components/SelectedPoint";
import { PointList } from "../components/PointList";
import { BookCard } from "../components/BookCard";
import { BalanceLine } from "../components/BalanceLine";
import { SupportNotice } from "../components/SupportNotice";
import { ErrorState } from "../components/ErrorState";
import { PageLoader } from "../components/PageLoader";
import { PaymentSuccess } from "../components/PaymentSuccess";
import { OrderTotal } from "../components/OrderTotal";
import { Price } from "../components/Price";
import { bookLabel, bukaLabel } from "../utils/format";
import { formatPhone, isCompletePhone, toBackendPhone } from "../utils/phone";
import { scrollIntoView } from "../utils/scroll";
import "../App.css";

// Leaflet and its cluster plugin are the heaviest part of the bundle and are
// only needed once a city has been picked, so they load in their own chunk.
const DeliveryMap = lazy(() => import("../components/DeliveryMap"));

interface FieldErrors {
  fullName?: string;
  phone?: string;
  email?: string;
}

const EMAIL_PATTERN = /^[^@\s]+@[^@\s]+\.[^@\s]+$/;
// СДЭК hands the parcel over against a passport, so the name has to be written
// the way it is there — in Cyrillic. Latin gets its own message: it is almost
// always a keyboard left on the wrong layout, and saying so is the fix.
const NAME_PATTERN = /^[А-Яа-яЁёЀ-ӿ\-'\s]{2,}$/;
const LATIN_PATTERN = /[a-z]/i;

function nameError(value: string): string | undefined {
  const name = value.trim();
  if (!name) return "Введите ФИО";
  if (LATIN_PATTERN.test(name)) return "Укажите ФИО кириллицей, латиница не допускается";
  if (!NAME_PATTERN.test(name)) return "Введите корректное ФИО";
  return undefined;
}

export function PreorderPage() {
  const { slug = "" } = useParams<{ slug: string }>();
  const session = useSession();
  const { book, error: bookError, loading: bookLoading } = useBookInfo(slug);

  useDocumentTitle(book ? `Предзаказ: ${book.title}` : "Оформление предзаказа");

  const [quantity, setQuantity] = useState(1);
  const [consentGiven, setConsentGiven] = useState(false);
  const [selectedCity, setSelectedCity] = useState<City | null>(null);
  const [deliveryPoints, setDeliveryPoints] = useState<DeliveryPoint[]>([]);
  const [previewPoint, setPreviewPoint] = useState<DeliveryPoint | null>(null);
  const [confirmedPoint, setConfirmedPoint] = useState<DeliveryPoint | null>(null);
  const [mapVisible, setMapVisible] = useState(false);
  const [mapCenter, setMapCenter] = useState<[number, number] | null>(null);
  const [loadingPoints, setLoadingPoints] = useState(false);
  const [pointsError, setPointsError] = useState<string | null>(null);

  const pointsSectionRef = useRef<HTMLDivElement>(null);
  // Set when the user picks a city, cleared once we have actually scrolled, so
  // a retry or a re-render never yanks the page around again.
  const pendingScrollRef = useRef(false);

  const [fullName, setFullName] = useState("");
  const [phone, setPhone] = useState("");
  const [email, setEmail] = useState("");
  const [errors, setErrors] = useState<FieldErrors>({});
  const [submitting, setSubmitting] = useState(false);
  const [submitError, setSubmitError] = useState<string | null>(null);
  const [orderSuccess, setOrderSuccess] = useState(false);

  useEffect(() => {
    if (!selectedCity) return;
    const controller = new AbortController();

    setLoadingPoints(true);
    setPointsError(null);
    setPreviewPoint(null);
    setConfirmedPoint(null);
    setMapVisible(false);

    fetchDeliveryPoints(String(selectedCity.code), controller.signal)
      .then((points) => {
        setDeliveryPoints(points);
        const firstWithCoords = points.find(
          (p) => p.location.latitude && p.location.longitude
        );
        if (firstWithCoords) {
          setMapCenter([firstWithCoords.location.latitude!, firstWithCoords.location.longitude!]);
          setMapVisible(true);
        }
        setLoadingPoints(false);
      })
      .catch((err: unknown) => {
        if (isAbortError(err)) return;
        setPointsError(
          errorMessage(err, {
            server: "Не удалось получить список пунктов выдачи. Попробуйте ещё раз.",
          })
        );
        setDeliveryPoints([]);
        setLoadingPoints(false);
      });

    return () => controller.abort();
  }, [selectedCity]);

  // Once the points are on screen, bring the map into view: the pickup-point
  // card renders below the fold, so on a phone the city choice looked like it
  // did nothing at all.
  useEffect(() => {
    if (loadingPoints || !pendingScrollRef.current) return;
    if (!mapVisible && !pointsError && deliveryPoints.length > 0) return;
    pendingScrollRef.current = false;
    scrollIntoView(pointsSectionRef.current);
  }, [loadingPoints, mapVisible, pointsError, deliveryPoints]);

  const authenticated = session.status === "authenticated";
  const refreshBalance = session.refresh;

  // The balance is re-read whenever the quantity moves: буки can be spent in
  // another tab, and the check below is only worth making against a current
  // number. The delay collapses a reader holding "+" down into one request
  // instead of twenty.
  //
  // What is remembered is the quantity the balance was last read for, not
  // whether this is the first run: that keeps the mount quiet — useSession has
  // just read the balance itself — and also skips the request when a reader
  // steps up and back down again within the delay.
  const checkedQuantity = useRef(quantity);
  useEffect(() => {
    if (!authenticated || checkedQuantity.current === quantity) return;

    const timer = setTimeout(() => {
      checkedQuantity.current = quantity;
      refreshBalance();
    }, BALANCE_RECHECK_DELAY_MS);

    return () => clearTimeout(timer);
  }, [quantity, authenticated, refreshBalance]);

  const handleCitySelect = useCallback((city: City | null) => {
    pendingScrollRef.current = city !== null;
    setSelectedCity(city);
    setPreviewPoint(null);
    setConfirmedPoint(null);
    setMapVisible(false);
    setDeliveryPoints([]);
    setMapCenter(null);
    setPointsError(null);
  }, []);

  const handlePointPreview = useCallback((point: DeliveryPoint) => {
    setPreviewPoint(point);
  }, []);

  const handlePointDeselect = useCallback(() => setPreviewPoint(null), []);

  const handleConfirmPoint = useCallback(
    (point: DeliveryPoint) => {
      setConfirmedPoint(point);
      setPreviewPoint(null);
      setMapVisible(false);

      const newErrors: FieldErrors = {};
      const fullNameError = nameError(fullName);
      if (fullNameError) newErrors.fullName = fullNameError;
      if (!phone.replace(/\D/g, "")) newErrors.phone = "Введите номер телефона";
      else if (!isCompletePhone(phone)) newErrors.phone = "Введите полный номер телефона";
      if (!email.trim()) newErrors.email = "Введите email";
      else if (!EMAIL_PATTERN.test(email.trim())) newErrors.email = "Введите корректный email";

      setErrors(newErrors);

      if (Object.keys(newErrors).length) {
        setTimeout(() => {
          scrollIntoView(
            document.getElementById(
              newErrors.fullName ? "fullName" : newErrors.phone ? "phone" : "email"
            ),
            "center"
          );
        }, 100);
      }
    },
    [fullName, phone, email]
  );

  const handleChangePoint = useCallback(() => {
    setConfirmedPoint(null);
    setPreviewPoint(null);
    setMapVisible(true);
  }, []);

  const validateAll = useCallback((): boolean => {
    const newErrors: FieldErrors = {};

    const fullNameError = nameError(fullName);
    if (fullNameError) newErrors.fullName = fullNameError;

    if (!phone.replace(/\D/g, "")) newErrors.phone = "Введите номер телефона";
    else if (!isCompletePhone(phone)) newErrors.phone = "Введите полный номер телефона";

    if (!email.trim()) newErrors.email = "Введите email";
    else if (!EMAIL_PATTERN.test(email.trim())) newErrors.email = "Введите корректный email";

    setErrors(newErrors);
    return Object.keys(newErrors).length === 0;
  }, [fullName, phone, email]);

  const detailsComplete =
    nameError(fullName) === undefined &&
    isCompletePhone(phone) &&
    EMAIL_PATTERN.test(email.trim()) &&
    confirmedPoint !== null;

  // Consent is required of everyone: being signed in is not itself consent to
  // pass personal data to the carrier for this particular order.
  const isFormValid = detailsComplete && consentGiven;

  const handleSubmit = useCallback(async () => {
    // Without book data there is no price: submitting here would create a
    // guest invoice for 0 ₽ with an "undefined" description.
    if (!book || !confirmedPoint || !validateAll()) return;

    setSubmitting(true);
    setSubmitError(null);

    const orderBody = {
      name: fullName.trim(),
      phone: toBackendPhone(phone),
      email: email.trim(),
      delivery_point: confirmedPoint.code,
      delivery_address: confirmedPoint.location.address_full ?? confirmedPoint.location.address,
      slug,
      quantity,
    };

    try {
      if (authenticated) {
        await apiFetch(CDEK_ENDPOINTS.submitOrder, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(orderBody),
        });
        setOrderSuccess(true);
      } else {
        const order = await apiFetch<{ order_id: string | number }>(
          CDEK_ENDPOINTS.submitGuestOrder,
          {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify(orderBody),
          }
        );

        const payment = await apiFetch<{ url: string }>(CDEK_ENDPOINTS.guestPay, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            preorder_id: order.order_id,
            name: fullName.trim(),
            email: email.trim(),
            phone: toBackendPhone(phone),
            description: `Предзаказ книги ${book.author}: ${book.title}`,
            // The invoice has to match the order created a moment ago, so the
            // amount is the same arithmetic the form has been showing.
            amount: book.price * quantity,
            action: "preorder",
          }),
        });

        window.location.href = payment.url;
      }
    } catch (err: unknown) {
      setSubmitError(
        errorMessage(err, {
          auth: "Сессия истекла. Обновите страницу и попробуйте снова.",
          server: "Не удалось оформить предзаказ. Попробуйте ещё раз через минуту.",
        })
      );
      setSubmitting(false);
    }
  }, [book, confirmedPoint, validateAll, fullName, phone, email, slug, quantity, authenticated]);

  // Nothing renders until both the book and the session are known: guessing
  // either makes the price and the consent checkbox flip after first paint.
  if (bookLoading || session.status === "unknown") {
    return (
      <div className="app">
        <PageLoader text="Загрузка информации о книге..." />
      </div>
    );
  }

  // No book means no price and no valid order — the form must not be reachable.
  if (bookError || !book) {
    return (
      <div className="app">
        <h1 className="app__title">Оформление предзаказа</h1>
        <ErrorState
          title="Не удалось открыть предзаказ"
          message={bookError ?? "Информация о книге недоступна."}
        />
      </div>
    );
  }

  // The form is only for a book that is actually taking preorders. Anything
  // else is decided once, from the first answer about the book.
  if (book.status === "for_sale") {
    return (
      <div className="app">
        <h1 className="app__title">Оформление предзаказа</h1>
        <ErrorState
          tone="info"
          title="Книга уже в продаже"
          message={`«${book.title}» вышла в продажу, поэтому предзаказ на неё больше не оформляется.`}
        />
      </div>
    );
  }

  if (book.status !== "preorder") {
    return (
      <div className="app">
        <h1 className="app__title">Оформление предзаказа</h1>
        <ErrorState
          tone="info"
          title="Предзаказ пока не открыт"
          message="Информация о предзаказе этой книги появится позже."
        />
      </div>
    );
  }

  if (orderSuccess) {
    return (
      <div className="app">
        <PaymentSuccess showOrdersLink />
      </div>
    );
  }

  const balance = session.balance;
  const totalPrice = book.price * quantity;

  // Guests pay by card, so the balance gate applies to signed-in readers only.
  // Their order is settled in буки, and an underfunded account cannot complete
  // it — showing the form would only lead to a failure at the last step.
  if (authenticated && balance && balance.books < totalPrice) {
    return (
      <div className="app">
        <h1 className="app__title">Оформление предзаказа</h1>
        <BalanceLine books={balance.books} short checking={session.checking} />
        {/* The book stays on screen: it is what the reader came for, and the
            shortfall only makes sense next to what it is a shortfall for. The
            picker comes with it, because for anything past one copy the way
            out of this screen is to ask for fewer — not only to top up. */}
        <BookCard
          book={book}
          authenticated
          quantity={quantity}
          onQuantityChange={setQuantity}
          maxQuantity={MAX_BOOKS_PER_ORDER}
        />
        <ErrorState
          title="Недостаточно буков"
          message={
            quantity > 1
              ? `${quantity} ${bookLabel(quantity)} по ${book.price} — это ${totalPrice} ${bukaLabel(totalPrice)}, а на вашем счету ${balance.books}. Уменьшите количество или пополните баланс.`
              : `Книга стоит ${book.price} ${bukaLabel(book.price)}, а на вашем счету ${balance.books}. Пополните баланс, и предзаказ можно будет оформить.`
          }
          action={
            <a className="error-state__link" href={TOPUP_URL}>
              Пополнить баланс
            </a>
          }
        />
      </div>
    );
  }

  return (
    <div className="app">
      <h1 className="app__title">Оформление предзаказа</h1>

      {balance && <BalanceLine books={balance.books} checking={session.checking} />}

      <BookCard
        book={book}
        authenticated={authenticated}
        quantity={quantity}
        onQuantityChange={setQuantity}
        maxQuantity={MAX_BOOKS_PER_ORDER}
      />

      <SupportNotice />

      <form
        className="bento-grid"
        noValidate
        onSubmit={(e) => {
          e.preventDefault();
          handleSubmit();
        }}
      >
        <div className="bento-card">
          <div className="bento-card__title">
            Контактные данные <span className="required-mark">*</span>
          </div>
          <div className="delivery-note">
            Эти данные нужны службе СДЭК для оформления доставки. Пожалуйста, указывайте свои
            личные данные корректно: ФИО — как в паспорте, по нему посылку выдадут в пункте
            выдачи.
          </div>
          <div className="form-fields">
            <div className="form-field">
              <label className="form-field__label" htmlFor="fullName">
                ФИО <span className="required-mark">*</span>
              </label>
              <input
                id="fullName"
                name="name"
                autoComplete="name"
                className={`form-field__input ${errors.fullName ? "form-field__input--error" : ""}`}
                type="text"
                placeholder="Иванов Иван Иванович"
                value={fullName}
                aria-invalid={errors.fullName ? true : undefined}
                aria-describedby={errors.fullName ? "fullName-error" : undefined}
                onChange={(e) => {
                  const value = e.target.value;
                  setFullName(value);
                  // Latin is flagged the moment it is typed rather than on
                  // submit: by then the whole name is in the wrong layout.
                  const latin = LATIN_PATTERN.test(value);
                  if (latin || errors.fullName) {
                    setErrors((prev) => ({
                      ...prev,
                      fullName: latin ? nameError(value) : undefined,
                    }));
                  }
                }}
              />
              {errors.fullName && (
                <span className="form-field__error" id="fullName-error">
                  {errors.fullName}
                </span>
              )}
            </div>

            <div className="form-field">
              <label className="form-field__label" htmlFor="phone">
                Телефон <span className="required-mark">*</span>
              </label>
              <input
                id="phone"
                name="tel"
                autoComplete="tel"
                inputMode="tel"
                className={`form-field__input ${errors.phone ? "form-field__input--error" : ""}`}
                type="tel"
                placeholder="+7 (___) ___-__-__"
                value={phone}
                aria-invalid={errors.phone ? true : undefined}
                aria-describedby={errors.phone ? "phone-error" : undefined}
                onChange={(e) => {
                  setPhone(formatPhone(e.target.value));
                  if (errors.phone) setErrors((prev) => ({ ...prev, phone: undefined }));
                }}
              />
              {errors.phone && (
                <span className="form-field__error" id="phone-error">
                  {errors.phone}
                </span>
              )}
            </div>

            <div className="form-field">
              <label className="form-field__label" htmlFor="email">
                Email <span className="required-mark">*</span>
              </label>
              <input
                id="email"
                name="email"
                autoComplete="email"
                inputMode="email"
                className={`form-field__input ${errors.email ? "form-field__input--error" : ""}`}
                type="email"
                placeholder="example@mail.ru"
                value={email}
                aria-invalid={errors.email ? true : undefined}
                aria-describedby={errors.email ? "email-error" : undefined}
                onChange={(e) => {
                  setEmail(e.target.value);
                  if (errors.email) setErrors((prev) => ({ ...prev, email: undefined }));
                }}
              />
              {errors.email && (
                <span className="form-field__error" id="email-error">
                  {errors.email}
                </span>
              )}
            </div>
          </div>
        </div>

        <div className="bento-card">
          <div className="bento-card__title">
            Населённый пункт <span className="required-mark">*</span>
          </div>
          <div className="delivery-note">
            Доставка осуществляется сервисом СДЭК. Выберите пункт, в котором вам удобно получить
            посылку.
          </div>
          <CitySearch onCitySelect={handleCitySelect} selectedCity={selectedCity} />
        </div>

        {selectedCity && (
          <div className="bento-card" ref={pointsSectionRef}>
            <div className="bento-card__title">
              Пункт выдачи <span className="required-mark">*</span>
            </div>

            {loadingPoints && <PageLoader text="Загрузка пунктов выдачи..." compact />}

            {pointsError && <ErrorState message={pointsError} />}

            {!loadingPoints && !pointsError && deliveryPoints.length === 0 && (
              <div className="error-message" role="status">
                В городе {selectedCity.full_name} не найдено пунктов выдачи
              </div>
            )}

            {mapVisible && !loadingPoints && !pointsError && (
              <div className="points-layout">
                <Suspense fallback={<PageLoader text="Загрузка карты..." compact />}>
                  <DeliveryMap
                    points={deliveryPoints}
                    center={mapCenter}
                    selectedUuid={previewPoint?.uuid ?? null}
                    onSelect={handlePointPreview}
                    onConfirm={handleConfirmPoint}
                    onDeselect={handlePointDeselect}
                  />
                </Suspense>
                <PointList
                  points={deliveryPoints}
                  selectedUuid={previewPoint?.uuid ?? null}
                  onSelect={handlePointPreview}
                  onConfirm={handleConfirmPoint}
                />
              </div>
            )}

            {confirmedPoint && (
              <div className="point-confirmed">
                <SelectedPoint point={confirmedPoint} />
                <button className="change-point-btn" onClick={handleChangePoint} type="button">
                  Сменить пункт
                </button>
              </div>
            )}
          </div>
        )}

        {submitError && (
          <div className="error-message" role="alert">
            {submitError}
          </div>
        )}

        {confirmedPoint && (
          <>
            <label className="consent-checkbox">
              <input
                type="checkbox"
                checked={consentGiven}
                onChange={(e) => setConsentGiven(e.target.checked)}
              />
              <span>
                Я выражаю{" "}
                <a href={`${BACKEND_URL}/alterlit-rules/?doc=privacy4`} target="_blank" rel="noopener noreferrer">
                  согласие на передачу и обработку персональных данных
                </a>{" "}
                в соответствии с{" "}
                <a href={`${BACKEND_URL}/alterlit-rules/?doc=privacy3`} target="_blank" rel="noopener noreferrer">
                  Политикой конфиденциальности
                </a>
              </span>
            </label>

            <OrderTotal quantity={quantity} unitPrice={book.price} coins={authenticated} />

            <button className="submit-btn" type="submit" disabled={!isFormValid || submitting}>
              {submitting ? (
                "Отправка..."
              ) : !detailsComplete ? (
                "Заполните все поля и выберите пункт выдачи"
              ) : !consentGiven ? (
                // Once the form itself is complete, name the one thing left.
                "Подтвердите согласие на обработку данных"
              ) : (
                <>
                  Оплатить <Price value={totalPrice} coins={authenticated} />
                </>
              )}
            </button>
          </>
        )}
      </form>
    </div>
  );
}

export default PreorderPage;
