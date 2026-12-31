import type { Catalogue } from "./catalogue";

/**
 * Russian.
 *
 * Typed as `Catalogue`, so a key added to English and not translated here is a
 * build error rather than an English word appearing mid-sentence on someone's
 * screen.
 *
 * Kubernetes vocabulary is left alone on purpose. «под», not «pod», is a word
 * Russian-speaking operators do use in speech, but the interface has to agree
 * with `kubectl get pods` and with what they will search for. Counted nouns
 * therefore carry the Russian forms of the *word* while the kind names stay as
 * the API spells them.
 */
export const ru: Catalogue = {
  nav: {
    clusterHealth: "Состояние всех кластеров",
    apiResources: "API-ресурсы",
    myAccess: "Ваш доступ",
    audit: "Аудит",
    changes: "Изменения",
    cost: "Стоимость",
    selectsLabels: "выбирает {selector}",
    allNamespacesLower: "все пространства имён",
    dataTable: "Таблица данных",
    protectsVerb: "защищает",
    scalesVerb: "масштабирует",
    actsOn: "действует на",
    nothingIsTheTop: "никем: {kind} стоит в самом начале цепочки",
    replicaCountSetHere: "число реплик задаётся здесь",
    replicaCountSetBy: "число реплик задаёт {kind} {name}",
    replicaCountSetHereUnlessScaled:
      "число реплик задаётся здесь, если его не задаёт автомасштабировщик, а их не прочитали",
    noServiceSelectsThese:
      "Ни один Service в этом пространстве имён не выбирает эти поды, поэтому внутри кластера трафик до этого объекта ({kind}) не доходит.",
    serviceResolvesExternal:
      "У этого сервиса нет селектора: он разрешается в {name}, а не во что-либо внутри кластера.",
    servesTlsFor: "обслуживает TLS для {hosts}",
    inVolumeUnmounted:
      "в томе {volume}, который не монтирует ни один контейнер",
    readOnlySuffix: ", только для чтения",
    fromSubPath: " из {subPath}",
    mountedAt: "смонтирован в {path}",
    projectedInto: "проецируется в {path}",
    envReadsKey: "{env} читает ключ {key}",
    keyNotInSubject: "ключа {key} нет в этом {kind}",
    keyNotInSubjectOptional:
      "ключа {key} нет в этом {kind}; он необязательный, поэтому под запустится и без него",
    noListAccess: "У вас нет прав смотреть этот список",
    noVendorAccess: "У вас нет прав смотреть ресурсы интеграции {vendor}",
    relatedResources: "Связанные ресурсы",
    runsOn: "Работает на",
    whatRunsHere: "Что здесь работает",
    needsToRun: "Нужно для запуска",
    needsToRunNote: "если чего-то из этого нет, под не запустится",
    usedBy: "Используется",
    usedByNote: "кто ссылается на это в спецификации своего пода",
    whatAnswersHere: "Кто здесь отвечает",
    whatAnswersHereNote: "кто создал поды за этим адресом",
    reachedThrough: "Трафик приходит через",
    reachedThroughNote: "что направляет трафик в эти поды",
    routedHereNote: "что направляет трафик на этот адрес",
    boundTo: "Привязано к",
    governedBy: "Под управлением",
    governedByNote:
      "действует по своему расписанию, и никто отсюда его об этом не просил",
    madeByAndMakes: "Кем создано и что создаёт",
    theServices: "Service в этом пространстве имён",
    theIngresses: "Ingress в этом пространстве имён",
    thePods: "поды в этом пространстве имён",
    notLookedAt: "Не проверялось",
    notLookedAtNote:
      "перечислены по имени, чтобы отсутствующая группа не читалась как пустая",
    noneRoutesHere:
      "нет: ни один Ingress или маршрут {where} не направляет трафик на этот адрес",
    noPodAnswers:
      "нет: ни один под {where} не подходит под селектор этого Service",
    noneReachesPods:
      "нет: ни один Service, Ingress или маршрут {where} не направляет трафик на эти поды",
    noneGoverns:
      "нет: ни один автомасштабировщик или бюджет прерываний {where} не действует на этот объект",
    deliveredBy: "Доставлено",
    deliveredFromPath: "из {path}",
    disruptionBudget: "Бюджет прерываний",
    autoscaling: "Автомасштабирование",
    tlsCertificate: "Сертификат TLS",
    configuration: "Конфигурация",
    everyKeyBecomesEnv: "каждый ключ становится переменной окружения",
    usedToPullImages: "используется для скачивания образов",
    identityItRunsAs: "удостоверение, под которым он работает",
    servesTlsForHosts: "обслуживает TLS для всех хостов этого Ingress",
    noSelector: "без селектора",
    notInThisNamespace: "в этом пространстве имён не существует",
    notInCluster: "не существует",
    notChecked: "не проверялось",
    nobodyDoes: "никто",
    overHttps: "по HTTPS",
    overHttpPlain: "по обычному HTTP",
    resourceBackend: "ресурсный бэкенд, по таким приложение не ходит",
    ownerNotController: "владелец, но не контроллер",
    noNamespaceValue: "без пространства имён",
    servicePublishesNoEndpoint: "Этот Service не публикует ни одного эндпоинта",
    stopPolicyNoRulesNote:
      "Поды готовы и опубликованы, но ни одно правило ingress никого не пускает, поэтому каждое подключение к ним отклоняется или отбрасывается, а прокси перед ними отвечает 502, 503 или 504. Разрешите клиента в правиле ingress (для Ingress это пространство имён контроллера) или удалите политику. Если сетевой плагин не применяет NetworkPolicy, она ни на что не влияет.",
    stopPolicyPortNote:
      "Поды готовы и опубликованы, но правила пускают только на другие порты, поэтому каждое подключение на {ports} отклоняется или отбрасывается, а прокси перед ними отвечает 502, 503 или 504. Добавьте {ports} в правило, которое пускает клиента. Если сетевой плагин не применяет NetworkPolicy, она ни на что не влияет.",
    stopPolicyClientPortNote:
      "Поды готовы и опубликованы, но {client} подключается из пространства имён {namespaces}, которое ни одно правило ingress не пускает на {ports}, поэтому его подключения отклоняются или отбрасываются, а каждый запрос через него получает 502, 503 или 504. Пустите это пространство имён на {ports}: правилом, в from которого есть namespaceSelector по kubernetes.io/metadata.name, а в ports есть {ports}, или удалите политику. Если сетевой плагин не применяет NetworkPolicy, она ни на что не влияет.",
    stopPolicyClientNote:
      "Поды готовы и опубликованы, но {client} подключается из пространства имён {namespaces}, которое не пускает ни одно правило ingress, поэтому его подключения отклоняются или отбрасываются, а каждый запрос через него получает 502, 503 или 504. Разрешите это пространство имён в from правила ingress через namespaceSelector по kubernetes.io/metadata.name или удалите политику. Если сетевой плагин не применяет NetworkPolicy, она ни на что не влияет.",
    doorUnsureNote: "Может ли подключиться {client}, не проверено: {why}.",
    doorWhyPoliciesUnread: "не удалось прочитать NetworkPolicy",
    doorWhyOtherPolicies:
      "здесь действуют ещё и объекты другого движка политик, которые не читаются, а разрешённое ими NetworkPolicy не отменяет",
    doorPoliciesUnread: "NetworkPolicy над этими подами прочитать не удалось",
    doorPoliciesUnreadFor:
      "NetworkPolicy над подами за {service} прочитать не удалось",
    doorWhyNoPort: "неизвестно, на какой порт Service отправляет маршрут",
    doorWhyNoIntegration:
      "ни одна интеграция здесь не знает, из каких подов подключается этот контроллер",
    doorWhyClientsReading: "его поды ещё читаются",
    doorWhyClientsUnread: "не удалось прочитать его поды",
    doorWhyNoClients: "у него нет ни одного работающего пода",
    doorWhyNamespacesUnread:
      "не удалось прочитать пространства имён, которые правило выбирает по меткам",
    doorWhyHostNetwork:
      "он работает в сети узла, а что политика видит в таком трафике, решает сетевой плагин",
    doorWhyByName:
      "правило, которое пустило бы его, называет порт по имени порта контейнера",
    doorWhyUnsettled:
      "политика, которая его пускает, может не выбирать эти поды",
    doorWhySomeClients: "часть его подов пускают, а часть нет",
    doorWhyIpBlock:
      "его адрес попадает в ipBlock, а применяется ли ipBlock к трафику подов, решает сетевой плагин",
    doorWhyUnevaluable: "не удалось вычислить селектор правила",
    doorWhyEgressUnread:
      "не удалось прочитать NetworkPolicy над его собственными подами",
    doorWhyEgressByPods:
      "правило egress над его подами выбирает, к каким подам можно подключаться, по меткам, а метки этих подов здесь не читаются",
    doorWhyEgressIpBlock:
      "правило egress над его подами называет адреса через ipBlock, а применяется ли ipBlock к трафику подов, решает сетевой плагин",
    doorEgressUnread:
      "NetworkPolicy над собственными подами {client} прочитать не удалось",
    stopPolicyEgressNote:
      "Поды готовы и опубликованы, но правила egress над собственными подами {client} в {namespaces} не выпускают их ни к одному из этих подов на {ports}, поэтому его подключения отбрасываются, а каждый запрос через него получает 502, 503 или 504. Добавьте в эту политику правило egress, у которого to выбирает это пространство имён, а ports содержит {ports}, или удалите политику. Если сетевой плагин не применяет NetworkPolicy, она ни на что не влияет.",
    portNumbered: "порт {n}",
    stopNoSliceNote:
      "{matched}, и ни один из них не попал ни в один эндпоинт этого Service. Причину эти объекты не сообщают: под попадает в срез через мгновение после того, как становится Ready, и не попадает вовсе, пока не работает контроллер эндпоинтов.",
    stopUnnamedPortNote:
      "{matched}, но он просит {asked}, а порта с таким именем не объявляет ни один контейнер, поэтому контроллер эндпоинтов пропускает их все. До них ничего не доходит. Назовите порт в контейнере или укажите в Service номер порта.",
    stopNoServiceNamed: "В этом пространстве имён нет Service с именем {name}",
    stopPublishesNothingYet:
      "По селектору {selector} пока ничего не опубликовано",
    stopNoPodCarries: "Ни у одного пода нет метки {selector}",
    stopScaledToZero: "Подов нет намеренно: {name} масштабирован до нуля",
    stopScaledToZeroSeveral:
      "Подов нет намеренно: {names} масштабированы до нуля",
    stopPodsBeingMade:
      "Подов с меткой {selector} пока нет: {name} создаёт свои поды",
    stopPodsBeingMadeSeveral:
      "Подов с меткой {selector} пока нет: {names} создают свои поды",
    stopPodsBeingMadeNote:
      "Их только что запросили, и адреса у них пока нет, поэтому подключения к этому адресу пока отклоняются. Это сбой, только если поды так и не появятся.",
    stopPodsRefusedNote:
      "Ни у одного пода нет метки {selector}: API-сервер не даёт {workloads} создать поды, поэтому подключения к этому адресу отклоняются. Почему и что изменить, сказано на странице {workloads}.",
    stopPodsRefusedHereNote:
      "Ни у одного пода нет метки {selector}: API-сервер не даёт этому {kind} создать поды, поэтому подключения к этому адресу отклоняются. Причина и что изменить написаны выше.",
    stopNearMissNote:
      "Ближе всех: {pods}. Подключения к этому адресу отклоняются, пока ни один под не подходит под весь селектор: добавьте метку {lacks} в их шаблон или уберите её из селектора.",
    stopScaledToZeroNote:
      "Подключения к этому адресу отклоняются, пока нагрузку не масштабируют обратно. Метки здесь ни при чём.",
    stopNotScheduledNote:
      "Ни один узел их не принял: они в Pending без узла, поэтому адреса у них нет и публиковать нечего. В их событиях сказано, почему планировщик их обходит.",
    stopNotStartedNote:
      "Они на узле, но ещё не запустились, поэтому адреса пока нет и публиковать нечего. В их событиях сказано, чего они ждут: образа, тома, Secret.",
    stopCrashLoopingNote:
      "Их контейнеры раз за разом завершаются, поэтому поды так и не становятся готовыми и публиковать нечего. Почему, скажут логи прошлого запуска.",
    stopTerminatingNote:
      "Они удаляются. Удаляемый под не готов, поэтому ничего не публикуется, пока не появится замена.",
    stopFailingReadinessNote:
      "Они работают, но не проходят проверку готовности, а Service не публикует эндпоинт для неготового пода, поэтому трафик отклоняется, пока они не готовы. Почему проверка не проходит, видно в событиях подов.",
    stopFinishedNote:
      "Они завершили работу и больше не будут обслуживать трафик. Service перед завершившимися подами ничего не публикует.",
    stopMixedNote:
      "Они не готовы по разным причинам. Вкладка Endpoints у этого Service называет состояние каждого.",
    stopOtherNote:
      "Почему, сказано в их собственном статусе. Вкладка Endpoints у этого Service называет состояние каждого.",
    stopComingUpNote:
      "Нагрузка за ним запускается: её поды на подходе, и готового адреса у них пока нет. Это сбой, только если они так и не станут готовыми, когда ожидание истечёт.",
    stopPodsUnreadNote:
      "Поды здесь прочитать не удалось, поэтому неизвестно, запускаются ли они ещё. Нагрузка за ним показывает только вердикт контроллера.",
    stopInSlicesNote:
      "Все адреса за этим Service есть в его срезах, и ни один не обслуживает. Поды здесь не читались, поэтому в каком они состоянии, не сказано.",
    stopRouteNotAcceptedTitle: "{gateway} не принимает этот маршрут",
    stopRouteNotAcceptedNote:
      "Контроллер ответил Accepted: False{said}. YAML маршрута корректен, но его никто не обслуживает: непринятый маршрут просто не программируется.",
    stopRefNotPermittedTitle:
      "Ссылка из этого маршрута не разрешена: ни один ReferenceGrant её не допускает",
    stopRefUnresolvedTitle: "Ссылка из этого маршрута не разрешилась",
    stopRefsUnresolvedNote:
      "Контроллер ответил ResolvedRefs: False{said}. Спецификация требует от реализации отказать затронутому трафику, а не пустить его в обход.",
    stopGatewayNotProgrammedTitle: "{gateway} не запрограммирован",
    stopGatewayNotProgrammedNote:
      "Контроллер ответил {condition}: False{said}.",
    targetPortNamed: "targetPort: {name}",
    stopUnnamedPortCause:
      "Ни один контейнер не объявляет порт, который запрашивает Service ({asked}), поэтому ничего не публикуется",
    listAndLast: "{list} и {last}",
    twoAnd: "{a} и {b}",
    backendNeverCreated:
      "{kind} направляет этот путь на бэкенд, которого никогда не создавали, поэтому контроллеру просто некуда отправить запрос.",
    headlessNothingBehind:
      "У headless Service нет собственного адреса. Его DNS-имя разворачивается в IP готовых подов, а когда за ним нет ни одного пода, не разворачивается ни во что.",
    connectionRefusedNothingBehind:
      "Всё, что доходит до этого адреса, получает отказ в соединении. Service есть и подключён, но за ним просто никого нет.",
    headlessMakersUnreadNote:
      "У headless Service нет собственного адреса. Его DNS-имя разворачивается в IP готовых подов, а когда за ним нет ни одного, не разворачивается ни во что. Deployments и StatefulSets здесь прочитать не удалось, поэтому неизвестно, масштабирован ли один из них до нуля или ему отказали в подах.",
    stopMakersUnreadNote:
      "Всё, что доходит до этого адреса, получает отказ в соединении. Deployments и StatefulSets здесь прочитать не удалось, поэтому неизвестно, масштабирован ли один из них до нуля или ему отказали в подах.",
    endpointsByHandNoneWritten:
      "У этого Service нет селектора и он ничего не публикует: его эндпоинты пишут вручную, и никто их не написал.",
    ingressStatesNoBackend:
      "Этот Ingress не называет бэкенда, поэтому ничего не маршрутизирует.",
    noServiceSelectsPod:
      "Ни один Service в этом пространстве имён не выбирает этот под, поэтому трафик до него ниоткуда в кластере не доходит.",
    noServiceSelectsPodNear:
      "Ни один Service в этом пространстве имён не выбирает этот под. Ближе всех {service}{more}: у пода есть {carries}, но нет {lacks}, поэтому трафик до него ниоткуда в кластере не доходит.",
    noServiceSelectsTheseNear:
      "Ни один Service в этом пространстве имён не выбирает эти поды. Ближе всех {service}{more}: у них есть {carries}, но нет {lacks}, поэтому внутри кластера трафик до этого объекта ({kind}) не доходит.",
    trafficPath: "Путь трафика",
    releases: "Релизы",
    charts: "Чарты",
    repositories: "Репозитории",
    reconcilers: "Реконсиляторы",
    sources: "Источники",
    controllers: "Контроллеры",
    reachableAt: "Доступен по",
    howTrafficGetsHere: "Как сюда приходит трафик",
    volumes: "Тома",
    subsets: "Наборы",
    routedDefinedNowhere: "Есть маршрут, но набор не определён",
    entryPoints: "Точки входа",
    renewal: "Продление",
    appSets: "Наборы",
    applicationSets: "Наборы приложений",
    projects: "Проекты",
    argoOwnWorkloads: "Собственные нагрузки Argo",
    argoOwnUi: "Собственный интерфейс Argo",
    itsObjects: "Его объекты",
    openApiSchema: "Схема OpenAPI",
    matchesSelectorNotPublished: "Подходит под селектор, но не публикуется",
    portsNotExposed: "Порты, которые Service не публикует",
    recentEvents: "Последние события",
    recentEventsInNamespace: "Последние события в этом пространстве имён",
    globalSettings: "Общие настройки",
    template: "Шаблон",
    revisions: "Ревизии",
    childrenRuns: "Запускает",
    conditions: "Условия",
    backends: "Бэкенды",
    access: "Доступ",
    selector: "Селектор",
    versions: "Версии",
    schema: "Схема",
    instances: "Экземпляры",
    definition: "Определение",
    podSelector: "Селектор подов",
    howDeclared: "Как это объявлено",
    published: "Публикуется",
    topology: "Топология",
    traffic: "Трафик",
    routes: "Маршруты",
    map: "Карта",
    controller: "Контроллер",
    operators: "Операторы",
    metadata: "Метаданные",
    allIntegrations: "Все интеграции",
    overview: "Обзор",
    workloads: "Нагрузки",
    cluster: "Кластер",
    network: "Сеть",
    storage: "Хранилище",
    config: "Конфигурация",
    integrations: "Интеграции",
    app: "Приложение",
    settings: "Настройки",
    attachedRoutes: "Привязанные маршруты",
    gatewaysUsingIt: "Gateways, которые его используют",
    fromThisMachine: "С этой машины",
    policies: "Политики",
    contents: "Содержимое",
    gwWeightZero: "вес 0: намеренно не получает трафик",
    gwSectionNamed: "секция {name}",
    externalSecrets: "External Secrets",
    secretProducers: "Производители Secret",
    secretStores: "Хранилища Secret",
    externalSecretsPageHint:
      "какой ExternalSecret должен записать каждый Secret и почему этого не произошло",
    keda: "KEDA",
    kedaPageHint:
      "какие нагрузки масштабирует KEDA, что сообщает scaler и где не хватает метрик",
  },
  columns: {
    govNow: "Сейчас",
    selects: "Выбирает",
    files: "Файлы",
    members: "Члены",
    racks: "Стойки",
    instances: "Инстансы",
    cluster: "Кластер",
    mode: "Режим",
    primaryInstance: "Primary",
    backupMethod: "Метод",
    connections: "Связи",
    providerId: "ID провайдера",
    resourceVersion: "Версия ресурса",
    uid: "UID",
    apiVersion: "Версия API",
    aDrainWaits: "Освобождение узла ждёт",
    setBy: "Задаёт",
    hpaScales: "Масштабирует",
    printedReference: "Масштабирует",
    printedMinPods: "Мин. подов",
    printedMaxPods: "Макс. подов",
    printedMinAvailable: "Мин. доступно",
    printedMaxUnavailable: "Макс. недоступно",
    printedAllowedDisruptions: "Можно прервать",
    cpu: "CPU",
    pods: "Поды",
    events: "События",
    ip: "IP",
    routing: "Маршрутизация",
    priority: "Приоритет",
    entryPoints: "Точки входа",
    subsets: "Подмножества",
    action: "Действие",
    applies: "Применяет",
    autoSync: "Автосинхронизация",
    binds: "Привязывает",
    cipherSuites: "Наборы шифров",
    controllerSays: "Контроллер сообщает",
    destination: "Назначение",
    destinations: "Назначения",
    details: "Подробности",
    dnsNames: "DNS-имена",
    domains: "Домены",
    endpoints: "Адреса",
    expires: "Истекает",
    exportTo: "Экспорт в",
    gateways: "Gateway",
    generators: "Генераторы",
    healthCheck: "Проверка здоровья",
    httpRoutes: "HTTP-маршруты",
    interval: "Интервал",
    issuer: "Издатель",
    leavesAlone: "Не трогает",
    location: "Расположение",
    maxVersion: "Макс. версия",
    middlewares: "Middleware",
    minVersion: "Мин. версия",
    notProvisioned: "Не выпущено",
    pod: "Под",
    project: "Проект",
    repository: "Репозиторий",
    requestor: "Запросил",
    resolution: "Разрешение",
    secret: "Секрет",
    serverDetails: "Сервер / подробности",
    servers: "Серверы",
    service: "Сервис",
    services: "Сервисы",
    sniStrict: "Строгий SNI",
    sourceRepos: "Исходные репозитории",
    suspended: "Приостановлено",
    sync: "Синхронизация",
    targetGroup: "Целевая группа",
    targetNS: "Целевой NS",
    targets: "Цели",
    tcpRoutes: "TCP-маршруты",
    tls: "TLS",
    toPodsLabelled: "К подам с метками",
    trafficPolicy: "Политика трафика",
    url: "URL",
    reachableAt: "Доступен по",
    wouldBeReachableAt: "Был бы доступен по",
    controlledBy: "Контролируется",
    objects: "Объекты",
    lastFetched: "Последняя загрузка",
    appliedBy: "Применяют",
    rules: "Правила",
    match: "Совпадение",
    backend: "Бэкенд",
    loadBalancerAddress: "Адрес балансировщика",
    containerRuntime: "Среда выполнения контейнеров",
    os: "ОС",
    architecture: "Архитектура",
    created: "Создан",
    pool: "Пул",
    instanceType: "Тип инстанса",
    cloud: "Облако",
    ephemeralStorage: "Эфемерное хранилище",
    headroom: "Запас",
    allocatable: "Доступно к выделению",
    lastRun: "Последний запуск",
    nextRun: "Следующий запуск",
    rollout: "Развёртывание",
    ingressAddress: "Адрес Ingress",
    podIp: "IP пода",
    hostIp: "IP узла",
    phase: "Фаза",
    entryPoint: "Точка входа",
    image: "Образ",
    lastExit: "Последнее завершение",
    requests: "Запросы",
    limits: "Лимиты",
    probes: "Проверки",
    resources: "Ресурсы",
    health: "Состояние",
    whatThisRevisionRuns: "что запускает эта ревизия",
    selector: "Селектор",
    object: "Объект",
    ownedBy: "Владелец",
    finalizers: "Финализаторы",
    definition: "Определение",
    imported: "импортирован",
    thisCluster: "Этот кластер",
    itKnows: "Он знает",
    alsoScraping: "Ещё собирает",
    metric: "Метрика",
    powers: "Даёт",
    scrapedFrom: "Источник",
    externalIp: "Внешний IP",
    externalName: "Внешнее имя",
    environment: "Окружение",
    says: "Указывает",
    assumedBy: "Кто принимает",
    listeners: "Слушатели",
    backendConfig: "Конфигурация бэкенда",
    edgeCache: "Edge-кэш",
    takenOutAfter: "Выводится через",
    revisionInline: "ревизия {n}",
    classParams: "Параметры класса",
    facing: "Схема",
    reachableFrom: "Откуда доступен",
    order: "Порядок",
    targetGroups: "Целевые группы",
    trafficIn: "вх.",
    trafficOut: "исх.",
    volumeExpansion: "Расширение тома",
    defaultClass: "Класс по умолчанию",
    ips: "IP",
    listener: "Слушатель",
    notCovered: "Не покрыто",
    servingNow: "Действует сейчас",
    issuedBy: "Кем выпущен",
    serial: "Серийный номер",
    conditions: "Условия",
    containers: "Контейнеры",
    shell: "Оболочка",
    placement: "Размещение",
    spotNode: "Spot-узел",
    serviceAccount: "Сервисный аккаунт",
    template: "Шаблон",
    howDeclared: "Как объявлен",
    governingService: "Управляющий Service",
    updateStrategy: "Стратегия обновления",
    usage: "Потребление",
    allowed: "разрешено",
    notAllowed: "запрещено",
    value: "Значение",
    binding: "Привязка",
    identity: "Удостоверение",
    clientId: "ID клиента",
    frontend: "Фронтенд",
    app: "Приложение",
    revision: "Ревизия",
    lastDeployed: "Последнее развёртывание",
    firstDeployed: "Первое развёртывание",
    description: "Описание",
    allNamespaces: "все пространства имён",
    container: "Контейнер",
    target: "Цель",
    port: "Порт",
    nodePort: "Порт узла",
    protocol: "Протокол",
    subset: "Набор",
    served: "Отдаётся",
    storage: "Хранение",
    printerColumns: "Колонки вывода",
    note: "Примечание",
    notReadyCount: "Не готовы",
    clusterIp: "IP кластера",
    progress: "Ход",
    message: "Сообщение",
    reason: "Причина",
    eventCount: "Повторы",
    runtime: "Среда выполнения",
    scheduling: "Планирование",
    provisioning: "Выделение",
    provisioner: "Поставщик",
    machine: "Машина",
    platform: "Платформа",
    completed: "Завершено",
    succeeded: "Успешно",
    spot: "Прерываемый",
    taints: "Ограничения",
    kubelet: "Kubelet",
    images: "Образы",
    spec: "Спецификация",
    volume: "Том",
    claim: "Заявка",
    requestsAndLimits: "Запросы и лимиты",
    backoffLimit: "Предел попыток",
    timeZone: "Часовой пояс",
    lastSuccess: "Последний успех",
    activeJobs: "Активные задания",
    tlsHosts: "Хосты TLS",
    storageClass: "Класс хранилища",
    upToDateCount: "Обновлено",
    availableCount: "Доступно",
    externalIps: "Внешние IP",
    loadBalancer: "Балансировщик",
    group: "Группа",
    kind: "Вид",
    scope: "Область",
    storageVersion: "Версия хранения",
    plural: "Множественное число",
    singular: "Единственное число",
    shortNames: "Короткие имена",
    categories: "Категории",
    source: "Источник",
    rev: "Рев.",
    chart: "Чарт",
    appVersion: "Версия приложения",
    updated: "Обновлён",
    annotations: "Аннотации",
    rule: "Правило",
    published: "Опубликовано",
    certificate: "Сертификат",
    covers: "Покрывает",
    valid: "Срок действия",
    state: "Состояние",
    zone: "Зона",
    labels: "Метки",
    writtenBy: "Кто изменял",
    fields: "Поля",
    selectors: "Селекторы",
    data: "Данные",
    serviceType: "Тип Service",
    sessionAffinity: "Привязка сессий",
    host: "Хост",
    path: "Путь",
    pathType: "Тип пути",
    backendService: "Service бэкенда",
    backendPort: "Порт бэкенда",
    secretType: "Тип Secret",
    targetSecret: "Целевой Secret",
    secretStore: "Хранилище Secret",
    secretStoreKind: "Тип хранилища",
    provider: "Провайдер",
    refreshTime: "Последнее обновление",
    creationPolicy: "Политика создания",
    controllerMessage: "Сообщение контроллера",
    controllerReason: "Причина контроллера",
    paused: "На паузе",
    targetWorkload: "Целевая нагрузка",
    lastActive: "Последняя активность",
    triggers: "Триггеры",
    hpa: "HPA",
    name: "Имя",
    namespace: "Пространство имён",
    age: "Возраст",
    memory: "Память",
    capacity: "Объём",
    resource: "Ресурс",
    requested: "Запрошено",
    limited: "Лимит",
    used: "Используется",
    extendedResource: "расширенный",
    accessModes: "Режимы доступа",
    replicas: "Реплики",
    retention: "Хранение",
    groups: "Группы",
    keys: "Ключи",
    status: "Состояние",
    ready: "Готовность",
    restarts: "Перезапуски",
    node: "Узел",
    cpuOfAllocatable: "CPU, % от allocatable",
    memoryOfAllocatable: "Память, % от allocatable",
    utilisation: "Загрузка",
    tableView: "Таблица",
    view: "Вид",
    strategy: "Стратегия",
    desired: "Требуется",
    current: "Запущено",
    completions: "Выполнено",
    schedule: "Расписание",
    suspend: "Пауза",
    active: "Активных",
    lastSchedule: "Последний запуск",
    type: "Тип",
    ports: "Порты",
    class: "Класс",
    hosts: "Хосты",
    paths: "Пути",
    address: "Адрес",
    roles: "Роли",
    role: "Роль",
    version: "Версия",
    internalIp: "Внутренний IP",
    podCap: "Лимит подов",
    reclaimPolicy: "Освобождение",
    bindingMode: "Режим привязки",
    expansion: "Расширение",
    parameters: "Параметры",
    delivery: "Доставка",
    stepClass: "классе",
    stepGateway: "шлюзе",
    stepListener: "слушателе",
    stepNamespace: "пространстве имён",
    stepRefs: "ссылках",
    stepRoute: "маршруте",
    stepBackend: "бэкенде",
    stepEndpoints: "эндпоинтах",
    stepPolicy: "сетевой политике",
    stepReachable: "достижимости",
    missingTag: "отсутствует",
    backends: "Бэкенды",
    addresses: "Адреса",
    routesFrom: "Маршруты из",
    attached: "Привязано",
    hostnames: "Хосты",
    readAt: "Прочитан как",
    crdBundle: "Набор CRD",
    controller: "Контроллер",
    weight: "Вес",
    behindIt: "За ним",
    kinds: "Типы",
    hostname: "Хост",
    gatewayAddress: "Адрес шлюза",
    listenerHostname: "Хост слушателя {host}",
    whoInfra: "инфра",
    whoYours: "ваша сторона",
    whoController: "контроллер",
    whoMachine: "эта машина",
    gwAsksListener: "маршрут просит",
    gwServesListener: "слушатель обслуживает",
    gwAsksNamespace: "маршрут живёт в",
    gwServesNamespace: "слушатель допускает",
    gwAsksPort: "ссылка просит порт",
    gwServesPorts: "Service обслуживает",
    gwAsksGeneric: "просит",
    gwServesGeneric: "обслуживает",
    attachesTo: "Прикрепляется к",
    sni: "SNI",
    trusts: "Доверяет",
    gateway: "Gateway",
    route: "Route",
    accepted: "Принят",
    grantFrom: "Откуда",
    grantTo: "Куда",
    serves: "Обслуживает",
    parents: "Родители",
    verdicts: "Вердикты",
    ciliumSelects: "Выбирает",
    ciliumInForce: "Действует",
    ciliumRules: "Правила",
    ciliumReach: "Куда",
    ciliumSecurityLabels: "Метки безопасности",
    programmed: "Запрограммирован",
  },
  action: {
    checkDeletion: "Проверить статус",
    deleteUnanswered:
      "Кластер не ответил. Проверьте, началось ли удаление, прежде чем повторять запрос.",
    deletePresent:
      "Объект на месте, удаление не началось. Для повтора введите имя ещё раз.",
    deleteGone: "Объект уже удалён. Можно закрыть окно.",
    deleteReplaced:
      "Под этим именем уже другой объект. Закройте окно и обновите список.",
    deleteStarted: "Удаление уже идёт. Можно закрыть окно.",
    deleteUnknown:
      "Не удалось проверить объект. Обновите список или повторите проверку.",
    laneLabelColour: "Цвет дорожки",
    laneLabelShort: "Короткий префикс",
    laneLabelFull: "Полное имя",
    filterOn: "Фильтр по {key}={value}",
    showAllLanes: "Показать все поды",
    laneLabelHint:
      "Как строка называет свою дорожку: только цветом, последними символами имени или полным именем.",
    laneRulePod: "дорожка = под",
    laneRuleOrdinal: "дорожка = порядковый номер",
    laneRuleNode: "дорожка = узел",
    laneRuleRun: "дорожка = запуск",
    legendGone: "· ушёл",
    eventsStories: "Истории",
    eventsAll: "Все события",
    warningsFirst: "Сначала предупреждения",
    newestFirst: "Сначала новые",
    showTimeline: "Хронология",
    hideTimeline: "Скрыть хронологию",
    storyWindow: "Окно",
    storyOrder: "Порядок",
    feedOptions: "Настройки ленты",
    showInaccessibleNamespaces: "Показать",
    connectToForward: "Подключитесь к кластеру, чтобы начать проброс портов.",
    siteHasItAt:
      "Не удалось скопировать адрес. Страница {site} доступна по адресу {url}.",
    addressOnClipboard: "Адрес {site} скопирован в буфер обмена: {url}",
    couldNotOpenBrowser: "Не удалось открыть браузер",
    kindYaml: "{kind} YAML",
    debugBusybox: "BusyBox (минимальный)",
    debugAlpine: "Alpine (оболочка + apk)",
    debugNetshoot: "Netshoot (сетевые инструменты)",
    debugUbuntu: "Ubuntu",
    debugCustom: "Свой…",
    findReplacement: "Найти замену",
    searchingEllipsis: "Поиск…",
    compactView: "Компактный вид",
    comfortableView: "Свободный вид",
    searchEllipsis: "Поиск…",
    writeNeedsUid:
      "Не удалось прочитать UID объекта. Откройте объект заново и повторите действие.",
    writeReplaced:
      "Объект заменён. Выберите его заново, чтобы проверить новый объект.",
    verbAnyway: "{verb} всё равно",
    portsOutOfRange: "Порты должны быть от 1 до 65535.",
    portForwardStartFailed: "Не удалось запустить проброс порта",
    portForwardStopFailed: "Не удалось остановить проброс порта",
    terminalListenersFailed: "Не удалось подключить слушатели терминала",
    copiedToClipboard: "Скопировано в буфер обмена",
    unknownBackendError: "Неизвестная ошибка бэкенда",
    undo: "Отменить",
    openOnSiteShort: "Открыть в {site}",
    valueNoun: "значение",
    readingGroup: "идёт чтение: {group}",
    listAnd: " и ",
    listComma: ", ",
    readLastRunOf: "Открыть лог последнего запуска {name}",
    readLogOf: "Открыть лог {name}",
    portForwardHint: "Проброс трафика с вашей машины в этот под.",
    quickPresets: "Быстрый выбор",
    clickToAutofillPorts:
      "Нажмите, чтобы подставить локальный и удалённый порты",
    localPort: "Локальный порт",
    remotePort: "Удалённый порт",
    autoReconnect: "Переподключаться автоматически",
    autoReconnectHint:
      "Повторять попытки, когда соединение обрывается или пропадает сам под",
    saveAsConfig: "Сохранить проброс",
    saveAsConfigHint:
      "Он останется на панели активности, и его можно будет запускать снова в одно нажатие",
    autoStart: "Запускать автоматически",
    autoStartHint: "Запускать сразу после подключения к этому кластеру",
    configName: "Название проброса",
    activePortForwards: "Активные пробросы",
    activeInline: "Активен",
    debugPodReady: "Под для отладки готов",
    debugPodReadyDetail: "Под для отладки «{pod}» создан на узле «{node}»",
    debugPodNotReady: "Под для отладки не готов",
    theDebugPod: "Под для отладки",
    onNode: "на узле",
    creatingDebugPod: "Создаём под для отладки…",
    waitingForPod: "Ждём под…",
    createPrivilegedDebugPodOnNode:
      "Создать привилегированный под для отладки на узле",
    targetNode: "Целевой узел",
    debugPodNamespace: "Пространство имён пода для отладки",
    debugPodNamespaceHint:
      "Пространство имён, в котором будет создан под для отладки",
    debugNodeWarningPre: "Будет создан",
    privilegedPod: "привилегированный под",
    debugNodeWarningPost:
      "с полным доступом к хосту. Файловая система хоста будет смонтирована в",
    repositoryAdded: "Репозиторий добавлен",
    repositoryAddedDetail: "Репозиторий «{name}» добавлен.",
    addRepositoryFailed: "Не удалось добавить репозиторий",
    repositoryRemoved: "Репозиторий удалён",
    repositoryRemovedDetail: "Репозиторий удалён.",
    removeRepositoryFailed: "Не удалось удалить репозиторий",
    repositoriesUpdated: "Репозитории обновлены",
    repositoriesUpdatedDetail: "Все репозитории Helm обновлены.",
    updateRepositoriesFailed: "Не удалось обновить репозитории",
    searchFailed: "Поиск не удался",
    chartInstalled: "Чарт установлен",
    chartInstalledDetail: "Релиз «{name}» установлен.",
    releaseUpgraded: "Релиз обновлён",
    releaseUpgradedDetail: "Релиз «{name}» обновлён.",
    upgradeFailed: "Обновление не удалось",
    removeRepository: "Удалить репозиторий",
    removeRepositoryConfirm: "Удалить репозиторий «{name}»?",
    openPortForwardPanel: "Открыть панель пробросов",
    portForwardActive: "Проброс активен",
    portForwardReconnecting: "Проброс переподключается",
    portForwardReconnected: "Проброс переподключён",
    portForwardStopped: "Проброс остановлен",
    portForwardError: "Ошибка проброса",
    started: "Начат",
    notStarted: "не начат",
    bufferFill: "Заполнение буфера",
    filterReconcilers: "Фильтровать реконсиляторы",
    filterReconcilersPlaceholder: "Фильтр по имени, пути, чарту или источнику",
    somethingWentWrong: "Что-то пошло не так",
    goHome: "На главную",
    yamlCopied: "YAML скопирован в буфер обмена.",
    viewKindDetails: "Подробнее о {kind}",
    invalidPort: "Неверный порт",
    invalidPortHint: "Введите номера портов от 1 до 65535",
    updating: "обновляется…",
    tabsMore: "ещё {n}",
    tabsMoreLabel: {
      one: "Ещё {n} вкладка не поместилась",
      few: "Ещё {n} вкладки не поместились",
      many: "Ещё {n} вкладок не поместились",
      other: "Ещё {n} вкладки не поместились",
    },
    tabsMoreHoldsOpen: "Среди них открытая вкладка: {tab}",
    manifestCopiedNamed: "Манифест {name} скопирован",
    kindManifest: "манифест {kind}",
    suspendedLower: "приостановлен",
    inTime: "через {time}",
    nowLower: "сейчас",
    unknownLower: "неизвестно",
    resourceWatchFailed: "Не удалось следить за ресурсом",
    eventBridgeLagged: {
      one: "Шина событий не успела и потеряла {n} обновление, поэтому список может быть неполным.",
      few: "Шина событий не успела и потеряла {n} обновления, поэтому список может быть неполным.",
      many: "Шина событий не успела и потеряла {n} обновлений, поэтому список может быть неполным.",
      other:
        "Шина событий не успела и потеряла {n} обновления, поэтому список может быть неполным.",
    },
    filterByHostVirtualServiceDestination:
      "Фильтр по хосту, VirtualService или назначению",
    manage: "Настроить",
    rolloutSubject: "по одному поду на каждый подходящий узел",
    today: "сегодня",
    eventsWarnings: "Предупреждения",
    eventsNormal: "Обычные",
    eventType: "Тип события",
    eventsFetched: "Сколько событий читать",
    noLimit: "Без ограничения",
    latestN: "Последние {n}",
    drainNamed: "Освободить узел {name}",
    cordonNamed: "Запретить планирование на {name}?",
    uncordonNamed: "Разрешить планирование на {name}?",
    drainAnyway: "Всё равно освободить",
    stopDraining: "Остановить",
    previousDrain: "Прежнее подключение · {context} · {name}",
    inCluster: "{context} · {text}",
    drainStartRefused: "Кластер {context} отказал в освобождении узла {name}.",
    drainStartFailed:
      "Не удалось начать освобождение узла {name} в кластере {context}.",
    drainChecking: "Проверяем подключение перед освобождением узла…",
    checkingNodeConnection: "Проверяем подключение к кластеру…",
    nodeChangeNotSent:
      "Команда не отправлена. Проверьте подключение к кластеру и повторите попытку.",
    drainNoSession: "Чтобы освободить узел, подключитесь к кластеру заново.",
    drainStopUnconfirmed:
      "Не удалось подтвердить остановку. Попробуйте остановить освобождение узла ещё раз.",
    drainStopping: "Запросили остановку. Ждём итоговый отчёт…",
    drainRunning: "Узел освобождается",
    drainEnded: "Освобождение {name} закончилось",
    reopenTheNodeToRead:
      "Откройте узел {name} в кластере {context}, чтобы прочитать отчёт об освобождении.",
    drainingAttempt: "Спрашиваем снова, попытка {n}",
    nodeIsDrained: "Узел освобождён.",
    drainStopped: "Освобождение остановилось.",
    drainCancelled: "Освобождение узла отменено.",
    drainStoppedByYou: "Вы остановили освобождение.",
    drainFailed: "Освобождение сломалось.",
    drainRefused: "Кластер отказал в освобождении.",
    drainUnanswered: "Результат освобождения узла неизвестен.",
    evictUnmanagedPods: "Двигать и поды, которые никто не пересоздаст",
    evictPodsWithLocalData: "Двигать и поды с локальными данными",
    openTheNodeFirst: "Сначала открыть узел",
    loadOlder: "Загрузить более ранние",
    hideHistory: "Скрыть историю",
    viewYaml: "Посмотреть YAML",
    editYaml: "Изменить YAML",
    yamlCopiedToClipboard: "YAML скопирован в буфер обмена.",
    manifestIsValid: "Манифест корректен, его можно применить.",
    formatted: "Отформатировано",
    yamlFormatted: "YAML отформатирован.",
    restored: "Восстановлено",
    contentRestoredFromHistory: "Содержимое восстановлено из истории.",
    unsavedChanges: "Несохранённые изменения",
    yamlProxyDraft:
      "Локальный черновик. Rubick не может проверить, от чьего имени выполнит запрос {proxy}. Скопируйте правки и подключитесь напрямую, чтобы применить их или открыть свою историю.",
    yamlUnverifiedDraft:
      "Локальный черновик. SelfSubjectReview не подтвердил вашу учётную запись. Скопируйте правки. Когда проверка заработает, заново откройте редактор, чтобы применить изменения или посмотреть историю. {error}",
    yamlCheckingConnection:
      "Проверяем, относится ли манифест к текущему подключению…",
    yamlVerificationFailed:
      "Не удалось проверить подключение для этого манифеста. {error}",
    yamlOpeningChanged:
      "Во время загрузки манифеста подключение изменилось. Откройте манифест заново.",
    discardYamlChanges: "Удалить несохранённые изменения YAML?",
    discardYamlBody:
      "Черновик хранится только в этом окне. Чтобы сохранить правки, скопируйте их перед закрытием.",
    discardChanges: "Удалить изменения",
    viewYamlManifest: "Просмотр YAML-манифеста",
    editYamlManifestHint:
      "Отредактируйте YAML-манифест и примените изменения к кластеру",
    yamlConnectionChanged:
      "Подключение изменилось. Скопируйте правки и заново откройте манифест перед применением.",
    yamlFromAnotherCluster:
      "Манифест прочитан из {cluster}. Сейчас открыт другой кластер. Скопируйте правки и заново откройте манифест в {cluster}.",
    yamlCarriesWithheld:
      "Скрыто: {keys}. Приложение не показывает закрытые ключи, поэтому в манифесте на их месте заглушка, и применение записало бы её как значение. Уберите скрытое из манифеста, чтобы применить остальное: предпросмотр покажет, сохранит ли его кластер.",
    yamlCopyWithheld:
      "В аннотации {annotation} скрыто: {keys}. Аннотация в кластере не тронута: приложение скрывает ключи в своей копии для экрана и не отправляет её при применении.",
    applyChangesQuestion: "Применить изменения?",
    applyManifestConfirm:
      "Манифест будет применён к вашему кластеру Kubernetes. Убедитесь, что вы проверили изменения.",
    dryRunFromServer: "Предпросмотр на сервере. Изменения не применялись.",
    dryRunAsking: "Спрашиваем кластер, что изменится…",
    dryRunInvalid: "Перед применением исправьте манифест. {error}",
    dryRunAccount:
      "Не удалось подтвердить, от чьего имени будет применён манифест. {error}",
    dryRunFailed:
      "Предпросмотр недоступен ({error}). Здесь видны только ваши правки.",
    dryRunFailedNoDiff:
      "Предпросмотр недоступен ({error}). Неизвестно, что изменится после применения.",
    replicasMovedUnderEditor:
      "Число реплик в кластере изменилось до {now} с тех пор, как манифест был прочитан. Применение установит {set}.",
    dryRunCreated: "будет создан",
    dryRunConfigured: "изменится",
    dryRunUnchanged: "не изменится",
    dryRunLiveUnread:
      "принят, но текущий объект прочитать не удалось, поэтому неизвестно, изменится ли что-то",
    dryRunUnanswered:
      "остался без ответа кластера. Неизвестно, что изменится после применения.",
    dryRunRefused: "отклонён, и настоящий apply будет отклонён так же",
    dryRunLocalEdits: "Ваши правки в файле",
    dryRunAgainstLive: "Черновик в сравнении с текущим объектом",
    dryRunNoEdits: "В файле нет правок для сравнения.",
    filterApplications: "Фильтровать Application",
    filterByNameProjectRepoObject:
      "Фильтр по имени, проекту, репозиторию или объекту",
    openInArgoCd: "Открыть {name} в Argo CD",
    debugNode: "Отладить узел",
    jumpToLatest: "К последним",
    forwardThisPort: "Пробросить порт",
    cronExpression: "cron-выражение",
    agoSuffix: "{age} назад",
    never: "никогда",
    lastSuccessAt: "последний успешный запуск {when}",
    cronRunning: "идёт",
    cronRefused: "не запустился",
    cronSucceeded: "успешно",
    cronNotSucceeded: "не удался",
    noRunSucceededYet: "ни один запуск ещё не завершился успешно",
    cronJobNeverFired: "этот CronJob ещё ни разу не запускался",
    suspendFlagNote: "ничего не запустится, пока не снят флаг suspend",
    scheduleUnreadable: "не удалось разобрать расписание",
    nextRunForbid:
      "будет пропущен, если {run} не закончится раньше: политика параллельности Forbid",
    nextRunForbidRefused:
      "будет пропущен: {run} не закончится, пока его поды отклоняют, а политика параллельности Forbid",
    nextRunReplace:
      "остановит {run}, который ещё идёт: политика параллельности Replace",
    theRunInFlight: "текущий прогон",
    runs: "Запуски",
    runsSubject: "задачи, которые этот CronJob ещё хранит",
    barUpToDate: {
      one: "актуален",
      few: "актуальны",
      many: "актуальны",
      other: "актуальны",
    },
    barOutdated: {
      one: "устарел",
      few: "устарели",
      many: "устарели",
      other: "устарели",
    },
    historyLimits:
      "хранит последние запуски: успешных до {succeeded}, неудачных до {failed}",
    jobsFailed: {
      one: "{n} неудачный",
      few: "{n} неудачных",
      many: "{n} неудачных",
      other: "{n} неудачных",
    },
    activePerController: "активных по данным контроллера: {n}",
    howDeclared: "Как это объявлено",
    keptHistoryLimits: "хранится {n} · сколько именно, задают лимиты истории",
    concurrency: "Параллельные запуски",
    startingDeadline: "Срок запуска",
    noStartingDeadline:
      "нет: последний пропущенный запуск всё равно стартует, с любым опозданием",
    emptyList: "пустой список",
    emptyObject: "пустой объект",
    blocksDeletion: "блокирует удаление, пока не снят",
    willBeRemovedIrreversible:
      "«{name}» будет удалён из кластера. Отменить это нельзя.",
    run: "Запуск",
    runSubject: "сколько должно завершиться успешно и во что обходятся повторы",
    successfulPodNeeded: "нужен один успешный под",
    atATime: "по {n} за раз",
    upTo: "не больше",
    noPodRunningLastFailed:
      "ни один под не выполняется, а последний завершился с ошибкой",
    timing: "Время выполнения",
    finished: "Завершён",
    stillRunning: "ещё выполняется",
    failedAt: "Завершён с ошибкой",
    endNotRecorded: "кластер не записал, когда",
    ranFor: "Длительность",
    deadline: "Крайний срок",
    afterStart: "{n} с после старта",
    nAvailable: "доступно: {n}",
    onCurrentSpec: "на текущей спецификации",
    updateStrategy: "Стратегия обновления",
    debugWithCopy: "Отладить на копии этого пода",
    debugWithEphemeral: "Отладить эфемерным контейнером",
    containerToAttach: "Контейнер, к которому подключить оболочку",
    attachShellTo: "Подключить оболочку к {name}, а открытую завершить",
    confirmByTyping: "Подтвердите действие, введя требуемый текст",
    typeWord: "Введите",
    toConfirm: "для подтверждения",
    nodeCordoned: "Узел закрыт для планирования",
    nodeCordonedDetail:
      "На узел {name} больше не будут назначаться новые поды.",
    nodeUncordoned: "Узел открыт для планирования",
    nodeUncordonedDetail: "На узел {name} снова можно назначать поды.",
    nodeDrained: "Узел освобождён",
    previousDrainResult: "Предыдущее освобождение · {context} · {text}",
    nodeDrainedDetail: "Узел {name} в кластере {context} освобождён.",
    cordonFailed: "Не удалось закрыть {node} для планирования",
    uncordonFailed: "Не удалось открыть {node} для планирования",
    viewLogs: "Открыть логи",
    shell: "Оболочка",
    unbound: "не привязан",
    upgradeRelease: "Обновить релиз",
    upgradeReleaseIn: "Обновление {name} в пространстве имён {namespace}",
    currentChart: "Текущий чарт",
    upgradeChart: "Чарт, на который обновить",
    upgradeChartHint:
      "Чарт из репозитория (repo/name), путь или URL. Релиз хранит имя и версию своего чарта, но не то, откуда он взят.",
    revision: "Ревизия",
    newVersionOptional: "Новая версия (необязательно)",
    leaveEmptyForLatest: "Оставьте пустым, чтобы взять последнюю",
    valuesPlaceholder: "# Значения для слияния\nreplicaCount: 3",
    upgrading: "Обновление…",
    paletteDescPod: "Нагрузка из одного контейнера",
    paletteDescDeployment: "Реплицируемая нагрузка",
    paletteDescService: "Постоянная сетевая точка входа",
    paletteDescIngress: "Правила HTTP-маршрутизации",
    paletteDescConfigMap: "Данные конфигурации",
    paletteDescSecret: "Секретные данные",
    templateWebService: "Веб-сервис",
    templateConfigBackedApp: "Приложение с конфигурацией",
    readingEllipsis: "Чтение…",
    askForLastRange: "Запросить последние {range}",
    rangeNeedsPrometheus:
      "Нужен Prometheus: metrics-server не хранит историю, по которой можно выбрать интервал",
    dismissJob: "Убрать {job} {name}",
    closeTerminal: "Закрыть терминал",
    startShellIn: "Запустить оболочку в {container}",
    readFiles: "Прочитать файлы",
    base64Copied: "Base64 ключа {key} скопирован: {size} двоичных данных.",
    deletePod: "Удалить под",
    creatingDebugContainer: "Создаём контейнер для отладки…",
    waitingForContainer: "Ждём контейнер…",
    debugContainerForPod: "Контейнер для отладки пода",
    initializing: "инициализация…",
    elapsed: "Прошло",
    debugPodTitle: "Отладка пода",
    debugPodPrefix: "Отладка пода",
    inNamespace: "в пространстве имён",
    debugMode: "Режим отладки",
    ephemeralContainerMode: "Эфемерный контейнер",
    ephemeralModeHint:
      "Добавить контейнер для отладки в существующий под без перезапуска",
    copyPodMode: "Копия пода",
    copyPodModeHint: "Создать копию пода с контейнером для отладки",
    debugImage: "Образ для отладки",
    selectDebugImage: "Выберите образ для отладки",
    customImagePlaceholder: "Свой образ (например, myregistry/debug:latest)",
    targetContainer: "Целевой контейнер",
    selectTargetContainer: "Выберите целевой контейнер",
    targetContainerHint:
      "Контейнер для отладки разделит пространство процессов с этим контейнером",
    shareProcessNamespace: "Общее пространство процессов",
    shareProcessNamespaceHint:
      "Разрешить контейнеру для отладки видеть процессы других контейнеров",
    traceProcesses: "Трассировка процессов",
    traceProcessesHint:
      "Добавляет capability SYS_PTRACE: работают strace и gdb, читаются файлы контейнера, запущенного от другого пользователя. Пространство имён с Pod Security уровня baseline или restricted откажет контейнеру с ней.",
    ephemeralUnsupported:
      "Эфемерные контейнеры требуют Kubernetes 1.25+. Этот кластер сообщает {version}, поэтому используйте «Копию пода».",
    unknownVersion: "неизвестную версию",
    intake: "приём",
    keepingOnlyMatches: "оставляем только совпадения",
    streaming: "Идёт чтение",
    streamingPartly: "Идёт чтение {followed} из {total}",
    mixedFormat: "смешанный",
    showInNamespace: "Показать {label} в {namespace}",
    showInNamespaceNarrows:
      "Показать {label} в {namespace}: вкладка сузится до этого пространства имён",
    scopeTabTo: "Сузить вкладку до {namespace}",
    ageOldSuffix: "назад",
    searchChartsPlaceholder: "Поиск чартов: nginx, redis, postgresql…",
    editResourceTitle: "Изменить {kind}: {name}",
    logDensityOverTime: "Плотность лога во времени",
    mapsKeptLinesOnly: "на карте только оставленные строки",
    densityOverTime: "Плотность во времени",
    expandDensityStrip: "Развернуть полосу плотности",
    collapseDensityStrip: "Свернуть полосу плотности до полоски",
    clickToJumpDragToFilter: "щелчок: переход · протяжка: фильтр",
    densityKeysHint:
      "Стрелки влево и вправо переходят между срезами, Enter прокручивает лог к срезу, Shift со стрелками выделяет диапазон времени, Escape снимает выделение.",
    filterBySource: "Фильтр по источнику",
    allSources: "все источники",
    showSecrets: "Показать секреты",
    collapse: "Свернуть",
    expand: "Развернуть",
    filterIdentities: "Фильтр удостоверений",
    filterIdentitiesPlaceholder:
      "Фильтр по удостоверению, ID клиента или поду…",
    filterHostsPlaceholder: "Фильтр по хосту или Service…",
    askAgain: "Спросить снова",
    supplierConnection: "Подключение {vendor}",
    readTheLast: "Прочитать за последние {range}",
    readWhatVendorKept: "Прочитать, что сохранил {vendor}",
    connectOne: "подключите его",
    legendShow: "Показать {name} в панели",
    legendHide: "Скрыть {name} с панели",
    legendSoloHint:
      "Его поток читается в любом случае. Двойной щелчок или Alt+щелчок оставит только {name}",
    legendOrPress: ", либо нажмите {key}",
    copyValue: "Копировать {value}",
    nameCopied: "Скопировано: {name}",
    copyContextName: "Копировать имя контекста",
    openInNewTab: "Открыть в новой вкладке",
    copyLink: "Копировать ссылку",
    readingActions: "Читаем, что можно сделать с объектом…",
    actionsNeedRead:
      "Не удалось прочитать объект, часть действий недоступна. Прочитать снова",
    openRow: "Открыть",
    openInPanel: "Открыть в боковой панели",
    copyQualifiedName: "Копировать имя с пространством имён",
    copyKubectlGet: "Копировать команду kubectl get",
    copyCommand: "Копировать команду",
    copyNeedsNamespace:
      "Выберите пространство имён, чтобы скопировать команду проверки прав в нём.",
    cliExample: "Это пример. Путь к kubeconfig скрыт.",
    cliCopyExample:
      "В примере путь к kubeconfig скрыт. Кнопка копирует команду с полным путём.",
    cliTargetChanged:
      "Подключение или его настройки изменились. Проверьте команду и повторите попытку.",
    cannotCopyContext:
      "PowerShell 5.1 искажает это имя контекста. Переименуйте контекст перед копированием команды.",
    learnMore: "Подробнее",
    recentChanges: "Недавние изменения",
    nativeHelmRelease: "Собственный релиз Helm",
    searchKindPlaceholder: "Поиск {kind}…",
    searchCrdsPlaceholder: "Поиск по CRD…",
    rollBackReleaseQuestion: "Откатить релиз?",
    rollBackReleaseDetail: "«{name}» будет откачен до ревизии {revision}.",
    uninstallRelease: "Удалить релиз",
    uninstallReleaseDetail:
      "Это навсегда удалит релиз Helm «{name}» и все ресурсы, которые он создал в пространстве имён «{namespace}». Отменить это нельзя.",
    installedByRelease: "Установлено этим релизом",
    notesHeading: "Заметки",
    valuesTab: "Значения",
    manifestTab: "Манифест",
    valuesOf: "Значения {name}",
    manifestOf: "Манифест {name}",
    valuesNote: "что этот релиз переопределяет в чарте",
    manifestNote: "что чарт на самом деле применил",
    helmDocumentNth: "Документ {n}",
    helmWithheldKeys:
      "{document}: скрыто {keys}. Релиз не тронут: приложение не показывает закрытые ключи, и заглушку на их месте оно поставило само, только для экрана.",
    helmWithheldRewritten:
      "{document}: скрыто {keys}. Релиз не тронут: приложение не показывает закрытые ключи, и заглушку на их месте оно поставило само, только для экрана. Чтобы её поставить, приложение записало этот документ заново, поэтому его вид здесь не такой, как в чарте.",
    helmWithheldUnread:
      "{document}: содержимое скрыто целиком. Релиз не тронут: здесь этот документ не читается как YAML, поэтому приложение не может сказать, есть ли в нём закрытый ключ, а такие ключи оно не показывает.",
    helmValuesWithheld:
      "Скрыто: {keys}. Релиз не тронут: приложение не показывает закрытые ключи, и заглушку на их месте оно поставило само, только для экрана.",
    helmNotesWithheld:
      "Скрыто: в этих заметках есть закрытый ключ, а такие ключи приложение не показывает. Релиз не тронут.",
    helmResourcesUnread:
      "{document}: в списке нет. Здесь этот документ не читается как YAML, поэтому приложение не может сказать, что он устанавливает.",
    releaseValuesCopied: "Значения релиза скопированы.",
    renderedManifestCopied: "Отрисованный манифест скопирован.",
    thisKindHere: "этот {kind}",
    atInline: "по адресу",
    servingClass: "обслуживает класс {name}",
    andClusterDefault: ", класс по умолчанию в этом кластере",
    scaleKind: "Масштабировать {kind} {name}",
    replicasLabel: "Количество реплик",
    scaleStillReading:
      "Что ещё задаёт это число, пока не ответило. Автоскейлер может вернуть число обратно.",
    scaleReadingAutoscaler: "Читаю, что ещё задаёт это число...",
    scaleCountUnread:
      "Текущее количество ещё не прочитано. Укажите, сколько реплик запустить.",
    scaleNeedsCount: "Укажите, сколько реплик запустить: 0 или больше.",
    scaleToZero:
      "Останавливает все поды. Ничего не отвечает, пока не вернуть реплики.",
    scaleNoChange: "Столько же, сколько сейчас, ничего не изменится.",
    scopeWindowToIt: "Переключить окно на него",
    itsOwnAlb: "собственный ALB",
    filterLoadBalancers: "Фильтр балансировщиков",
    filterAlbPlaceholder: "Фильтр по группе, Ingress или хосту…",
    albSharedTitle: "Один балансировщик, несколько пространств имён",
    albOrderClashTitle: "Два Ingress претендуют на порядок {order}",
    albDisagreeTitle: "Участники расходятся в {field}",
    albNoParamsTitle: "Нет IngressClassParams с именем {name}",
    notSet: "не задано",
    notSetHere: "здесь не задано",
    anywhereSubnetsAllow: "откуда разрешают подсети",
    anyHost: "любой хост",
    addHelmRepository: "Добавить репозиторий Helm",
    addHelmRepositoryHint:
      "Добавьте репозиторий чартов Helm, чтобы искать и устанавливать из него чарты.",
    repositoryName: "Имя репозитория",
    repositoryNamePlaceholder: "например, bitnami",
    repositoryUrl: "URL репозитория",
    repositoryUrlPlaceholder: "например, https://charts.bitnami.com/bitnami",
    adding: "Добавление…",
    authenticationRequired: "Требуется аутентификация",
    authentication: "Аутентификация",
    contextLabel: "Контекст:",
    commandLabel: "Команда:",
    unexpectedError: "Непредвиденная ошибка",
    renderFailed: "Что-то пошло не так при отрисовке.",
    expandRow: "Развернуть {name}",
    openOnSite: "Открыть {name} в {site}",
    panelWidth: "Ширина панели",
    openWhatDeliversIt: "Открыть то, что его доставляет",
    openAutoscaler: "Открыть автомасштабировщик",
    hpaBoundsLead:
      "Чтобы получить другое число, измените границы автомасштабировщика:",
    hpaBoundsChange: "Изменить границы",
    hpaBoundsUnchanged:
      "У {name} уже minReplicas {min} и maxReplicas {max}. Измените одно из значений, чтобы задать новые границы.",
    hpaBoundsConfirm:
      "Задать для {name} minReplicas {min} и maxReplicas {max}?",
    hpaMinTooLow: "minReplicas должно быть не меньше 1.",
    hpaMinAboveMax: "minReplicas не может быть больше maxReplicas.",
    hpaBoundsSaved: "Автомасштабировщик обновлён",
    hpaBoundsSavedDetail:
      "{name} теперь держит число реплик от {min} до {max}.",
    hpaBoundsFailed: "Не удалось изменить автомасштабировщик",
    openIt: "Открыть",
    termsAreQueryAgain: {
      one: "{list} снова запрос",
      few: "{list} снова запросы",
      many: "{list} снова запросы",
      other: "{list} снова запросы",
    },
    termsAreQueryAgainHint:
      "Новые строки теперь сохраняются; те, что уже отброшены, не вернутся.",
    keepingOnly: "Оставляем только {list}",
    keepingOnlyHint:
      "Строки, которые не подходят, отбрасываются на лету. То, что уже в буфере, остаётся.",
    filterCertificates: "Фильтровать сертификаты",
    filterCertificatesPlaceholder:
      "Фильтр по имени, пространству имён, хосту или издателю",
    valueCopied: "Значение {label} скопировано.",
    filterTheLog: "Фильтровать лог",
    textOrKeyValue: "текст или key=value",
    valueOfKey: "значение {key}",
    backToAllFields: "Назад ко всем полям (backspace)",
    allFields: "Все поля",
    valuesOfKey: "Значения {key}",
    fieldsInBufferedLog: "Поля в буфере лога",
    chipIntakeTitle:
      "{label}, приём: неподходящие строки отбрасываются на входе",
    chipQueryTitle: "{label}, запрос по строкам в буфере",
    chipQueryTimeTitle:
      "{label}, запрос по строкам в буфере. Диапазон времени не может быть приёмом: он заканчивается в прошлом, поэтому отбросил бы все строки, которые ещё придут.",
    chipFrozenTitle:
      "{label}, заморожено: эти строки остаются в буфере, пока поток идёт, и не считаются в «Держать»",
    startFreezeLabel:
      "Заморозить {label}: держать эти строки, пока поток идёт; в «Держать» они не считаются",
    stopFreezeLabel: "Разморозить {label}: эти строки снова могут вытесняться",
    startFreezeTitle: "Заморозить этот интервал",
    stopFreezeTitle: "Разморозить этот интервал",
    thawFrozen: "разморозить",
    frozenNote:
      "Строки с {range} остаются в буфере, пока поток идёт, и не считаются в «Держать». Нажмите, чтобы разморозить.",
    stopIntakeLabel:
      "Перестать отбрасывать строки, не подходящие под {label}. Новые строки будут сохраняться, а уже отброшенные не вернутся",
    startIntakeLabel:
      "Оставлять только строки, подходящие под {label}; остальные отбрасываются на входе",
    stopIntakeTitle:
      "Обратно к запросу. Новые строки будут сохраняться, уже отброшенные не вернутся.",
    startIntakeTitle:
      "Оставлять только {label}. Строки, которые не подходят, отбрасываются на входе, поэтому в буфере будет больше нужного.",
    removeTerm: "Убрать {label}",
    filterHosts: "Фильтровать хосты",
    filterByHostServiceObject: "Фильтр по хосту, service или объекту",
    podRestarted: "Pod: перезапуск запущен",
    podRestartingDetail: "Pod {name} перезапускается.",
    failedToRestartPod: "Не удалось перезапустить {name}",
    deleteDebugPod: "Удалить отладочный Pod {pod}?",
    debugPodDeleteHint:
      "Удалите его, когда закончите, чтобы освободить ресурсы кластера",
    deleteNow: "Удалить сейчас",
    failedToDelete: "Не удалось удалить",
    foundReplacementPod: "Замена найдена",
    switchingTo: "Переходим к {name}",
    noReplacementFound: "Замена не найдена",
    replacementNotLookedFor: "Не удалось поискать замену",
    seeContainers: "Перейти к контейнерам",
    seeConditions: "Перейти к условиям",
    kindScaledTo: {
      one: "{kind} {name} масштабирован до {n} реплики.",
      few: "{kind} {name} масштабирован до {n} реплик.",
      many: "{kind} {name} масштабирован до {n} реплик.",
      other: "{kind} {name} масштабирован до {n} реплик.",
    },
    failedToScaleKind: "Не удалось масштабировать {kind}",
    outOfSync: "Не синхронизировано",
    needsAttention: "Требует внимания",
    all: "Все",
    notDelivered: "Не доставлено",
    readingInline: "чтение…",
    cordon: "Запретить планирование",
    uncordon: "Разрешить планирование",
    drain: "Освободить узел",
    connected: "Подключено",
    ended: "Завершено",
    idle: "Ожидание",
    openScopes: "Открытые вкладки",
    newTabAria: "Новая вкладка. Клавиша меню открывает её на другом кластере.",
    newTabHere: "Новая вкладка здесь",
    rightClickForAnotherCluster: "Правый щелчок открывает на другом кластере.",
    newTabOn: "Новая вкладка на",
    closeTab: "Закрыть вкладку",
    closeNamed: "Закрыть {name}",
    tabKeepsShell:
      "В {target} запущена оболочка. Если закрыть вкладку, оболочка завершится.",
    filterNamespaces: "Фильтр пространств имён",
    filterNamespacesPlaceholder: "Фильтр пространств имён…",
    typeNamespacePlaceholder: "Введите пространство имён…",
    details: "Подробности",
    copyDetails: "Скопировать подробности",
    chooseNamespace: "Выбрать пространство имён",
    filterClusters: "Фильтр кластеров",
    filterClustersPlaceholder: "Фильтр кластеров…",
    change: "Изменить…",
    reload: "Перечитать",
    skipToContent: "К содержимому",
    useTheDefault: "По умолчанию",
    chooseDifferentFile: "Выбрать другой файл…",
    debugContainerReady: "Контейнер для отладки готов",
    debugContainerReadyDetail: "Контейнер «{container}» готов в поде «{pod}»",
    debugCheckPods:
      "{reason}. Проверьте в списке Pods в {location}, появился ли Pod отладки для {target}",
    debugCheckEphemeral:
      "{reason}. Проверьте временные контейнеры Pod {target} в {location}",
    debugLocation: "{context} · {pod}",
    debugStatusUnread: "Не удалось проверить Pod отладки",
    debugReleaseFailed: "Не удалось прекратить наблюдение за Pod отладки",
    debugCleanupUnconfirmed:
      "Не удалось подтвердить удаление Pod {pod} в кластере {context}. {reason}",
    debugFailed: "Отладка не удалась",
    debugPodRemoved: "Созданный для неё Pod {pod} удалён.",
    debugPodLeft:
      "Не удалось подтвердить удаление Pod {pod}. Проверьте его состояние на странице Pod.",
    invalidImage: "Некорректный образ",
    invalidImageDetail: "Выберите или введите корректный образ для отладки",
    debugPodDeletionRequested: "Запрос на удаление отладочного Pod принят",
    failedToDeletePod: "Не удалось удалить под",
    containerNotReady: "Контейнер не готов",
    debugContainerInPod: "Контейнер для отладки в поде",
    didNotBecomeReady: "не стал готов за отведённое время.",
    lastStatus: "Последнее состояние",
    goToOverview: "Перейти к обзору",
    goToPods: "Перейти к Pods",
    goToDeployments: "Перейти к Deployments",
    goToServices: "Перейти к Services",
    goToNodes: "Перейти к Nodes",
    goToConfigMaps: "Перейти к ConfigMaps",
    goToSecrets: "Перейти к Secrets",
    goToEvents: "Перейти к Events",
    goToChanges: "Перейти к изменениям",
    goToCost: "Перейти к стоимости",
    goToHelm: "Перейти к Helm",
    goToTopology: "Перейти к топологии",
    goToTraffic: "Перейти к трафику",
    goToApiResources: "Перейти к API-ресурсам",
    goToMyAccess: "Перейти к вашему доступу",
    goToAudit: "Перейти к аудиту",
    goToSettings: "Перейти к настройкам",
    paletteRecent: "Недавнее",
    paletteNavigation: "Навигация",
    paletteResources: "Ресурсы",
    matchedByNamespaceOnly: "Совпадает только пространство имён: {query}",
    paletteKinds: "Виды ресурсов",
    paletteThisObject: "Этот объект",
    actionsOn: "Действия с",
    filterActions: "Фильтр действий…",
    readingObject: "Читаем {name}…",
    commandPalette: "Палитра команд",
    searchResourcesActionsPages: "Поиск ресурсов, действий и страниц",
    searchThisCluster: "Поиск в этом кластере…",
    searchOrBang: "Поиск ресурсов или ! для выбора кластера…",
    results: "Результаты",
    hintScopeToIt: "искать в нём",
    hintUseAsScope: "выбрать областью",
    hintOpenList: "открыть список",
    searchAllNamespaces: "Искать во всех пространствах имён",
    hintComplete: "дополнить",
    hintRun: "выполнить",
    hintActions: "действия",
    hintNewTab: "новая вкладка",
    hintDropCluster: "убрать кластер",
    hintACluster: "кластер",
    hintTypeAllPrefix: "введите",
    hintTypeAllSuffix: "для всех",
    dropScope: "Убрать {label}",
    dropScopeAria:
      "Убрать {label} и снова искать в собственной области каждого кластера",
    alreadyConnectedSearched: "ищем только в уже подключённых",
    reading: "Чтение…",
    rollbackInitiated: "Откат запущен",
    rollbackInitiatedDetail: "Релиз откатывается.",
    rollbackFailed: "Не удалось откатить",
    releaseUninstalled: "Релиз удалён",
    releaseUninstalledDetail: "Релиз Helm успешно удалён.",
    uninstallFailed: "Не удалось удалить релиз",
    openHelmRelease: "Открыть HelmRelease",
    managedByFlux: "Управляется Flux",
    releaseHeading: "Релиз",
    revisionsHeading: "Ревизии",
    unset: "не задан",
    kindScaled: "{kind} масштабирован",
    kindScaledDetail: {
      one: "{kind} {name} масштабирован до {n} реплики.",
      few: "{kind} {name} масштабирован до {n} реплик.",
      many: "{kind} {name} масштабирован до {n} реплик.",
      other: "{kind} {name} масштабирован до {n} реплик.",
    },
    scaleKindFailed: "Не удалось масштабировать {kind}",
    kindRestarted: "{kind}: перезапуск запущен",
    kindRestartingDetail: "{kind} {name} перезапускается.",
    kindRestartRecorded: "{kind}: перезапуск записан",
    restartKindFailed: "Не удалось перезапустить {kind}",
    imageUpdated: "Образ обновлён",
    imageUpdatedDetail: "Образ контейнера {container} обновлён до {image}.",
    updateImageFailed: "Не удалось обновить образ",
    selectPod: "Выберите под",
    updateContainerImage: "Обновить образ контейнера",
    newImage: "Новый образ",
    imagePlaceholder: "например, nginx:1.21",
    update: "Обновить",
    deleteKindFailed: "Не удалось удалить {kind}",
    yes: "да",
    no: "нет",
    allNamespaces: "Все пространства имён",
    selectNamespace: "Выберите пространство имён",
    searchReleases: "Поиск релизов…",
    helmCliRequired: "Нужен Helm CLI",
    resume: "Возобновить",
    suspend: "Приостановить",
    reconcile: "Синхронизировать",
    viewCrd: "Показать CRD",
    installing: "Установка…",
    installChart: "Установить чарт",
    installChartHint: "Установка {name} в ваш кластер",
    releaseName: "Имя релиза",
    versionOptional: "Версия (необязательно)",
    valuesYamlOptional: "Values (YAML, необязательно)",
    helmUpgradeCarriesWithheld:
      "В этих значениях стоит заглушка, которую приложение показывает вместо закрытого ключа, и обновление записало бы её как ключ. Впишите на её место сам ключ или очистите значения: без значений helm оставит те, что уже есть у релиза.",
    helmInstallCarriesWithheld:
      "В этих значениях стоит заглушка, которую приложение показывает вместо закрытого ключа, и установка записала бы её как ключ. Впишите на её место сам ключ.",
    createNamespace: "Создать пространство имён",
    waitForReady: "Ждать готовности",
    configureInSettings: "Открыть настройки",
    installHelm: "Установить Helm",
    search: "Поиск",
    filterEventsPlaceholder: "Фильтр событий…",
    hintOpen: "открыть",
    hintMove: "выбрать",
    hintSearch: "поиск",
    chooseFile: "Выбрать файл…",
    lookAgain: "Искать снова",
    error: "Ошибка",
    kindDeletionRequested: "Запрос на удаление {kind} принят",
    deleteFailed: "Не удалось удалить {kind} {name}",
    resourceNoun: "ресурс",
    deleteKindQuestion: "Удалить {kind}?",
    willDelete: "Объект {name} будет удалён.",
    willDeleteInNamespace:
      "Объект {name} в пространстве имён {namespace} будет удалён.",
    couldNotDo: "Не удалось {action} {name}",
    restartWhileUnready:
      "Готовы не все поды: {ready} из {desired}. Перезапуск запустит тот же шаблон, и поды, которые падают или не проходят проверки, снова поведут себя так же. {pods}",
    restartSeeWhy: "Причина видна на вкладке Pods.",
    notPermitted:
      "Ваши права этого не позволяют: на {check} кластер отвечает no.",
    notPermittedEither:
      "Ваши права этого не позволяют: на {check} и на {other} кластер отвечает no.",
    notThroughKubectlProxy:
      "Недоступно в этой сессии: она идёт в кластер через kubectl proxy, а он отклоняет любой запрос exec и attach, что бы ни разрешали ваши права.",
    validationPassed: "Проверка пройдена",
    applySucceeded: "Применение выполнено",
    applyFailed: "Не удалось применить",
    applyPartial: "Применена только часть документов",
    applyUnanswered: "Кластер не ответил",
    historyThisConnection:
      "Сохранённая история недоступна. Новые версии видны только в этом подключении.",
    historyNotSaved: "Не удалось сохранить правку в истории.",
    historySavedTemporary: "Правка сохранена только для этого подключения.",
    historyTemporaryRevision: "Только в этом подключении",
    historyApplied: "Применено",
    historyRestoring: "Восстанавливаем версию…",
    historyRevisionUnread: "Не удалось восстановить эту версию",
    historyReadFailed: "Не удалось прочитать историю правок. {error}",
    typeNamePlaceholder: "Введите имя для подтверждения",
    applyDocApplied: "{id} применён",
    applyDocRefused: "{id} отклонён: {said}",
    applyDocUnverified:
      "{id} не отправлен. Не удалось проверить подключение. {said}",
    applyDocUnanswered:
      "{id} остался без ответа ({said}). Возможно, он применён: посмотрите объект, прежде чем применять снова.",
    applyDocNotSent: "{id} не отправлен",
    writeRefusedLead: "Кластер отказал:",
    writeFailedLead: "Не получилось:",
    writeUnanswered: "Кластер не ответил",
    checkOriginalWrite:
      "Изменение могло сохраниться. Перед повтором проверьте объект в исходном подключении. {said}",
    rolloutNotTracked:
      "Наблюдение за {id} не началось. В ответе кластера не хватает UID или номера поколения.",
    previousClusterWrite: "Прежний кластер · {title}",
    unconfirmedClusterWrite: "Кластер не подтверждён · {title}",
    writeUnansweredDetail:
      "Ответ не пришёл ({said}). Возможно, кластер всё равно это выполнил: проверьте, прежде чем повторять.",
    custom: "Указать вручную",
    stripFull: "Полная",
    stripFullHint: "Объём во времени, с часами и счётчиками ошибок",
    stripBand: "Полоска",
    stripBandHint:
      "Несколько пикселей: где ошибки; по ней всё так же можно щёлкать, и она отмечает видимую часть",
    stripHidden: "Скрыта",
    stripHiddenHint:
      "Карты нет совсем: вместе с ней исчезают переход по щелчку и выделение диапазона времени",
    viewCompact: "Компактно",
    viewCompactHint: "По строке на запись, поля в строке",
    viewTable: "Таблица",
    viewTableHint: "Уровень словом, сообщение переносится целиком",
    viewRaw: "Как есть",
    viewRawHint: "Строка целиком, без кодов цвета",
    repeats: "Повторы",
    collapseRepeatsHint:
      "Сворачивать идущие подряд строки, которые различаются только числами, временем и идентификаторами, в одну со счётчиком и интервалом",
    previousRun: "Предыдущий запуск",
    previousRunOnHint:
      "Читается запуск до текущего. Нажмите, чтобы вернуться к текущему",
    previousRunOffHint:
      "Читать запуск до текущего: при crash loop именно он напечатал причину",
    follow: "Следовать",
    followOnHint: "Следим за концом. Нажмите, чтобы остановиться и почитать",
    followOffHint: "Перейти к последней строке и следовать за ней",
    followResumeHint:
      "Пока поток остановлен, новых строк нет. Нажмите, чтобы снова читать и следовать за последней строкой",
    followPreviousRunHint:
      "Предыдущий запуск читается целиком, за ним не следят. Выключите «Предыдущий запуск», чтобы следить за текущим",
    followRefusedHint:
      "Кластер отказал в доступе к логам. Нажмите, чтобы перейти к последней строке",
    followEndedHint:
      "Здесь больше не за чем следить: все потоки закончились или их лог пропал. Нажмите, чтобы перейти к последней строке",
    keepLines: "Хранить {n}",
    keepLinesHint: "Сколько строк подгрузить и затем хранить",
    startStreamHint: "Подключиться к контейнеру и следить за выводом",
    stopStreamHint: "Перестать читать из контейнера",
    connecting: "Подключение",
    streamLive: "Онлайн",
    streamLivePartly: "Онлайн {followed} из {total}",
    streamLivePartlyHint:
      "Следим за {followed} из {total}; почему не за остальными, сказано в уведомлениях выше. Нажмите, чтобы перестать читать",
    streamPaused: "Пауза",
    filtering: "фильтрую…",
    streamStopped: "Остановлен",
    moreLogActions: "Другие действия с логом",
    densityStrip: "Полоса плотности",
    showEveryLine: "Показать каждую строку",
    showEveryContainer: "Показать все контейнеры",
    showAllContainers: "Показать все контейнеры",
    interleaveAnyway: "Всё равно смешать",
    clearQuery: "Очистить запрос",
    downloadFailed: "Не удалось скачать",
    logSaved: {
      one: "Сохранён {n} лог",
      few: "Сохранено {n} лога",
      many: "Сохранено {n} логов",
      other: "Сохранено {n} лога",
    },
    logsPartlySaved: {
      one: "Сохранён {n} лог из {total}",
      few: "Сохранено {n} лога из {total}",
      many: "Сохранено {n} логов из {total}",
      other: "Сохранено {n} лога из {total}",
    },
    notSaved: "Не сохранены:",
    downloadFailedDetail: "Не удалось прочитать лог из API",
    confirm: "Подтвердить",
    processing: "Выполняется…",
    openActions: "Открыть действия",
    openFullPage: "Открыть страницу",
    copyName: "Копировать имя",
    dragToResize:
      "Потяните, чтобы изменить ширину · двойной щелчок вернёт исходную",
    more: "Ещё",
    moreActions: "Другие действия",
    foldedActions: "В этом меню: {list}",
    goBack: "Вернуться",
    show: "Показать",
    hide: "Скрыть",
    reveal: "Показать",
    revealAll: "Показать всё",
    hideAll: "Скрыть все",
    copyAll: "Копировать всё",
    copyBase64: "Копировать base64",
    clearSearch: "Очистить поиск",
    logs: "Логи",
    updateImage: "Обновить образ",
    scale: "Масштабировать",
    scaleAnyway: "Всё равно масштабировать",
    restart: "Перезапустить",
    debug: "Отладить",
    portForward: "Проброс порта",
    restartDeletesIt: "Перезапустить (удалит его)",
    podFinishedNoShell:
      "Под завершился: {phase}. Подключать оболочку уже не к чему.",
    podStoppedNoShell:
      "Под остановлен. Его контейнеров больше нет, подключаться не к чему.",
    noContainerRunningYet:
      "Ни один контейнер ещё не запущен: под в состоянии {phase}{note}.",
    waitingNote: " · {container} {reason}",
    waitingIn: " · в {container}",
    containerNotListening:
      "Слушать некому: {container} не запущен, проброс на его порт никуда не попадёт.",
    podEndedNoForward:
      "Слушать некому: под завершился ({phase}), и его контейнеры больше не запустятся.",
    nothingListeningYet:
      "Пока никто не слушает: ни один контейнер не запущен, под в состоянии {phase}{note}.",
    serviceDeclaresNoPorts:
      "Этот Service не объявляет портов, пробрасывать нечего.",
    endpointsUnreadable:
      "Не удалось прочитать эндпоинты этого Service: {error}",
    noReadyEndpoints:
      "Готовых эндпоинтов нет: за этим Service никого нет, пробрасывать не к чему.",
    deleteSubjectTitle: "Удалить {subject}?",
    deleteSubjectBody: "Удаление {subject} {effect}",
    restartSubjectTitle: "Перезапустить {subject}?",
    restartPlanUnknown: "Заменит каждый под по стратегии обновления.",
    restartNothingRuns: "Подов нет, заменять нечего.",
    restartPlanRolling:
      "Заменит {replaces} постепенно: {unavailable}, {extra}.",
    restartNoneUnavailable: "все поды остаются доступными",
    restartNoExtra: "лишних подов не запускается",
    restartPlanOrdered:
      "Заменит {replaces} по одному, от {last} до {first}, каждый после того, как предыдущий станет Ready.",
    restartPlanOrderedBatch: {
      one: "Заменит {replaces} от {last} до {first}, до {n} пода за раз, если в кластере включён maxUnavailable для StatefulSet, иначе по одному.",
      few: "Заменит {replaces} от {last} до {first}, до {n} подов за раз, если в кластере включён maxUnavailable для StatefulSet, иначе по одному.",
      many: "Заменит {replaces} от {last} до {first}, до {n} подов за раз, если в кластере включён maxUnavailable для StatefulSet, иначе по одному.",
      other:
        "Заменит {replaces} от {last} до {first}, до {n} пода за раз, если в кластере включён maxUnavailable для StatefulSet, иначе по одному.",
    },
    restartPartitionHolds:
      "Поды с порядковым номером ниже {partition} останутся на текущем шаблоне (partition {partition}).",
    restartPartitionHoldsAll:
      "Ничего не перезапустится: partition {partition} держит все поды на текущем шаблоне.",
    restartPlanPaused:
      "Пока ничего не перезапустится: выкатка на паузе, поды заменятся только после её возобновления.",
    restartPlanOnDelete:
      "Пока ничего не перезапустится: при OnDelete под получает изменение, только когда его удаляют. Удалите поды сами, чтобы перезапустить их.",
    restartNoNodes:
      "Ни на одном узле нет пода этого DaemonSet, заменять нечего.",
    restartPlanNodes: {
      one: "Заменит под на каждом из {nodes}, по {n} узлу за раз.",
      few: "Заменит под на каждом из {nodes}, по {n} узла за раз.",
      many: "Заменит под на каждом из {nodes}, по {n} узлов за раз.",
      other: "Заменит под на каждом из {nodes}, по {n} узла за раз.",
    },
    restartPlanNodesSurge: {
      one: "Заменит под на каждом из {nodes}: на {n} узле за раз новый под запускается до остановки старого.",
      few: "Заменит под на каждом из {nodes}: на {n} узлах за раз новый под запускается до остановки старого.",
      many: "Заменит под на каждом из {nodes}: на {n} узлах за раз новый под запускается до остановки старого.",
      other:
        "Заменит под на каждом из {nodes}: на {n} узла за раз новый под запускается до остановки старого.",
    },
    restartPodBody:
      "Перезапуск пода означает его удаление. Удаление пода {name} {effect}",
    effectPodUnread:
      "произойдёт сразу. Создаст ли кто-то замену, зависит от его владельца, а он ещё не прочитан.",
    effectPodOwned: "произойдёт сразу. Его {kind} {name} создаст замену.",
    effectPodBare:
      "произойдёт сразу. Под никому не принадлежит, поэтому вернуть его будет некому.",
    effectPodUncontrolled:
      "произойдёт сразу. {kind} {name} владеет им, но не управляет, поэтому вернуть его будет некому.",
    effectPodFinished:
      "произойдёт сразу, и его логи пропадут. Его Job {name} не заменяет завершившийся под.",
    effectDeployment:
      "удалит его, его ReplicaSet и все поды, которые они держат.",
    effectStatefulSet: "удалит его и его поды.",
    effectStatefulSetUnread:
      "удалит его и его поды. Останутся ли PersistentVolumeClaim, зависит от его volumeClaimTemplates, а они ещё не прочитаны.",
    effectStatefulSetClaimsStay:
      "удалит его и его поды. PersistentVolumeClaim, созданные по его volumeClaimTemplates ({templates}), останутся вместе с данными и продолжат стоить денег: его persistentVolumeClaimRetentionPolicy при удалении указывает Retain.",
    effectStatefulSetClaimsGo:
      "удалит его, его поды и PersistentVolumeClaim, созданные по его volumeClaimTemplates ({templates}): его persistentVolumeClaimRetentionPolicy при удалении указывает Delete.",
    effectDaemonSet: "удалит его и его под на каждом узле, где он работает.",
    effectJob: "удалит его и созданные им поды вместе с их логами.",
    effectCronJob:
      "остановит расписание и удалит его вместе с созданными им Job и их подами.",
    effectService:
      "удалит его адрес. Всё, что разрешает это имя, перестанет доходить до этих подов.",
    effectConfigLike:
      "не тронет запущенные поды, но любой под, который его монтирует, не сможет стартовать, пока его не создадут заново.",
    effectClaim:
      "освободит том. В зависимости от политики возврата у storage class данные могут быть стёрты.",
    effectVolume:
      "удалит объект тома. Переживут ли это данные, решает его политика возврата.",
    effectCrd:
      "удалит вид ресурса, который он определяет, и все объекты этого вида во всех пространствах имён. Отменить это нельзя.",
    effectPermanent: "необратимо.",
    podSubject: "Pod {name}",
    validate: "Проверить",
    apply: "Применить",
    applyAnyway: "Всё равно применить",
    formatYaml: "Форматировать YAML",
    copyToClipboard: "Копировать в буфер обмена",
    resetToOriginal: "Вернуть исходное",
    toggleDiffView: "Показать различия",
    history: "История",
    viewDetails: "Подробнее",
    viewInstances: "Показать экземпляры",
    viewHistory: "Показать историю",
    remove: "Удалить",
    rollBack: "Откатить",
    rollBackToThis: "Откатить к этой ревизии",
    rollBackBefore: "Откатить к состоянию до этого",
    rollbackTitle: "Откатить {subject} к ревизии {n}?",
    rollbackBody:
      "Шаблон подов станет таким, каким он записан в ревизии {n}, и контроллер развернёт его, как любое другое изменение.",
    rollbackWhatChanges: "Что изменится",
    rollbackCurrentUnknown:
      "Текущую ревизию прочитать не удалось, поэтому неизвестно, что изменится.",
    rollbackStarted: "{kind} {name} разворачивает шаблон ревизии {n}.",
    rollbackAlreadyThere:
      "{kind} {name} уже работает на шаблоне ревизии {n}; ничего не изменено.",
    uninstall: "Удалить",
    install: "Установить",
    upgrade: "Обновить",
    addRepository: "Добавить репозиторий",
    updateAll: "Обновить все",
    backToReleases: "Назад к релизам",
    checkAgain: "Проверить снова",
    copyUrl: "Копировать URL",
    leave: "Выйти",
    keepWaiting: "Продолжить ожидание",
    startDebug: "Начать отладку",
    stop: "Остановить",
    starting: "Запуск…",
    startPortForward: "Запустить проброс",
    saveChanges: "Сохранить изменения",
    savePortForward: "Сохранить проброс",
    copyDiagnostics: "Копировать диагностику",
    downloadAndInstall: "Скачать и установить",
    checkForUpdates: "Проверить обновления",
    checking: "Проверка…",
    disconnect: "Отключить",
    connect: "Подключить",
    edit: "Изменить",
    test: "Проверить",
    testing: "Проверка…",
    saving: "Сохраняем…",
    disconnecting: "Отключаем…",
    clear: "Очистить",
    import: "Импортировать",
    copyLinesInView: "Копировать видимые строки",
    downloadFullLog: "Скачать полный лог",
    clearBuffered: "Очистить буфер",
    reconnect: "Переподключиться",
    startNewShell: "Запустить новую оболочку",
    followAgain: "Следовать снова",
    followNewRun: "Следовать за новым запуском",
    showCurrentRun: "Показать текущий запуск",
    showFewer: "Показать меньше",
    showAll: "Показать все {n}",
    cancel: "Отмена",
    close: "Закрыть",
    save: "Сохранить",
    delete: "Удалить",
    pickOneNamespace: "Выбрать одно пространство имён",
    retry: "Повторить",
    download: "Скачать",
    refresh: "Обновить",
    copy: "Копировать",
    copied: "Скопировано",
    copyFailed: "Не удалось скопировать",
    openInBrowser: "Открыть в браузере",
    back: "Назад",
    gwFilterPlaceholder: "имя, хост, шлюз…",
    filterRoutes: "Фильтр маршрутов",
    filterByKind: "Фильтр по типу",
    allKinds: "Все типы",
    hideMap: "Скрыть карту",
    map: "Карта",
    openGateways: "Открыть Gateways →",
    copyListenerHostname: "Хост слушателя {host}",
    inInline: "в",
    probe: "Проверить",
    openScopedTo: "Открыть {plural} в пространстве имён {namespace}",
    copyKindAddress: "Адрес {kind}",
    probing: "Проверяем…",
    copyManifest: "Скопировать манифест",
    grantManifestCopied: "Манифест ReferenceGrant скопирован",
    copyHost: "Хост {host}",
    copyResolvedIp: "Разрешённый адрес {ip}",
    copyGatewayAddress: "Адрес шлюза {address}",
    sortByColumn: "Сортировать по этой колонке",
    editKeyLabel: "Значение {key}",
    keyUpdated: "{key} обновлён",
    keyUpdateFailed: "Не удалось записать {key}",
    runNow: "Запустить сейчас",
    runNowTitle: "Запустить этот CronJob сейчас",
    runNowBody:
      "Создаст Job из шаблона {name}, так же как это сделало бы расписание. Дальше им займётся контроллер.",
    runNowName: "Имя запуска",
    cronRunStarted: "Запуск создан",
    cronRunStartedName: "Job {name} создан",
    cronRunFailed: "Не удалось запустить",
    copyPair: "Скопировать {pair}",
    toInline: "к",
    viaGateway: "через Gateway",
  },
  activity: {
    forwardDialogServiceHint:
      "Направить трафик с этой машины в этот Service через один из его готовых подов. Если под пропадёт, проброс переключится на другой.",
    servicePort: "Порт Service",
    podPort: "Порт в поде",
    localPortEmptyHint: "Оставьте пустым, чтобы выбрать свободный порт.",
    opensAt: "Откроется по адресу {address}",
    opensOnFreePort:
      "Откроется на свободном локальном порту, его выберет система при запуске.",
    localPortPrivileged:
      "Для порта {port} на этой машине нужны права администратора. Используйте {suggestion} или оставьте поле пустым, чтобы выбрать свободный порт.",
    localPortInUse:
      "Порт {port} на этой машине уже занят. Используйте {suggestion} или оставьте поле пустым, чтобы выбрать свободный порт.",
    useSuggestedPort: "Использовать {port}",
    localPortInvalid: "Локальный порт: число от 1 до 65535 или пустое поле.",
    remotePortInvalid: "Порт: число от 1 до 65535.",
    savedNeedsLocalPort:
      "Сохранённому пробросу нужен постоянный локальный порт. Укажите его или отключите сохранение.",
    forwardMovedTitle: "Проброс порта переключён",
    forwardFailedTitle: "Проброс порта остановлен",
    failedForwards: "Завершено",
    dismissForward: "Убрать {pod}",
    viaInline: "через {kind} {name}",
    forwardStarted: "Проброс порта запущен",
    forwardingDetail: "Проброс localhost:{local} → {pod}:{remote}",
    forwardStopped: "Проброс порта остановлен",
    forwardDialogHint: "Направить трафик с этой машины в этот под.",
    saveAsConfig: "Сохранить проброс",
    saveAsConfigHint:
      "Он останется на панели активности, и его можно будет запускать снова в одно нажатие",
    configName: "Название проброса",
    forwardNameExample: "API авторизации",
    activeForwards: "Активные пробросы",
    activeFallback: "Активен",
    reconnectingInline: "переподключение",
    runningElsewhere: "В работе в других кластерах",
    missingTarget: "Не указана цель",
    missingTargetDetail: "Нужно указать имя пода и пространство имён.",
    invalidPort: "Неверный порт",
    invalidPortDetail: "Порт должен быть от 1 до 65535.",
    saveForwardFailed: "Не удалось сохранить проброс порта",
    createForwardFailed: "Не удалось создать проброс порта",
    editPortForward: "Изменить проброс порта",
    newPortForward: "Новый проброс порта",
    forwardSavedFor:
      "Сохранён для {context} и доступен на панели активности, пока вы его не удалите.",
    localPort: "Локальный порт",
    remotePort: "Удалённый порт",
    autoReconnect: "Переподключаться автоматически",
    autoReconnectHint:
      "Повторять попытки, когда соединение обрывается или пропадает сам под.",
    autoStartLabel: "Запускать автоматически",
    autoStartHint: "Запускать сразу после подключения к этому кластеру.",
    panel: "Панель активности",
    saved: "Сохранённые",
    startAll: "Запустить все",
    new: "Новый",
    autoStart: "авто",
    connectToManageForwards:
      "Подключитесь к кластеру, чтобы управлять пробросами портов",
    noForwardsSaved: "Для {context} не сохранено ни одного проброса",
    forwardsSavedElsewhere: {
      one: "{n} проброс сохранён в другом кластере. Чтобы им воспользоваться, переключитесь на этот кластер.",
      few: "{n} проброса сохранено в других кластерах. Чтобы ими воспользоваться, переключитесь на эти кластеры.",
      many: "{n} пробросов сохранено в других кластерах. Чтобы ими воспользоваться, переключитесь на эти кластеры.",
      other:
        "{n} проброса сохранено в других кластерах. Чтобы ими воспользоваться, переключитесь на эти кластеры.",
    },
    forwardSavedHint:
      "Сохранённый здесь проброс можно запустить снова, не указывая заново ни пода, ни портов.",
    startForwardFailed: "Не удалось запустить проброс портов",
    stopForwardFailed: "Не удалось остановить проброс портов",
    startedForwards: "Пробросы портов запущены",
    startedForwardsDetail:
      "Запущено: {started}, уже работали: {skipped}, не удалось: {failed}.",
    startAllFailed: "Не удалось запустить пробросы портов",
    stopForwarding: "Остановить проброс для {pod}",
    startNamed: "Запустить {name}",
    stopNamed: "Остановить {name}",
    moreActionsFor: "Другие действия для {name}",
    finished: "Завершены",
    sessions: "Сессии",
    running: "В работе",
    panelPortForwards: "Пробросы портов",
    title: "Активность",
    idle: "активность",
    ports: "Порты",
    terminals: "Оболочки",
    endShell: "Завершить оболочку в {pod}",
    shellIdle: "ожидание",
    shellConnecting: "подключение",
    shellConnected: "подключено",
    shellClosing: "завершается",
    shellDisconnected: "завершено",
    shellError: "ошибка",
    shellOutputMissed: "Часть вывода оболочки могла потеряться",
    shellOutputMissedBody: {
      one: "Окно не успевало и отбросило {count} событие. Того, что оболочка напечатала за это время, в её панели может не быть.",
      few: "Окно не успевало и отбросило {count} события. Того, что оболочка напечатала за это время, в её панели может не быть.",
      many: "Окно не успевало и отбросило {count} событий. Того, что оболочка напечатала за это время, в её панели может не быть.",
      other:
        "Окно не успевало и отбросило {count} события. Того, что оболочка напечатала за это время, в её панели может не быть.",
    },
    shellEndedOnLeave: "Оболочка завершена",
    shellEndedOnLeaveBody:
      "Оболочка в {target} завершена, потому что её вкладка перешла на другую страницу.",
    readingTerminals: "Читается список открытых оболочек",
    terminalsStale:
      "Не удалось обновить список открытых оболочек. Последние данные могли устареть.",
    terminalsUnread: "Не удалось прочитать список открытых оболочек",
    forwardsUnread: "Не удалось прочитать сохранённые пробросы портов.",
    endShellFailed: "Не удалось завершить оболочку",
    deleteForwardTitle: "Удалить сохранённый проброс {name}?",
    deleteForwardBody:
      "Его больше не предложат запустить. Уже запущенный проброс продолжит работать, пока вы его не остановите.",
    jobs: "Задачи",
    // Three forms, and the plural rule picks between them by the number:
    // 1 проброс, 2 проброса, 5 пробросов, 21 проброс.
    portForwards: {
      one: "{n} проброс",
      few: "{n} проброса",
      many: "{n} пробросов",
      other: "{n} проброса",
    },
    watchCount: {
      one: "{n} наблюдение",
      few: "{n} наблюдения",
      many: "{n} наблюдений",
      other: "{n} наблюдения",
    },
    watching: "Наблюдение",
    writes: "Изменения",
    writesEmpty: "Ни одно изменение не сорвалось",
    writesEmptyHint:
      "Отказанное, неудавшееся или оставшееся без ответа изменение остаётся здесь, когда сообщение о нём уже исчезло.",
    clearWrites: "Очистить",
    clearPreviousWrites: "Очистить прежние записи",
    previousConnections: "Прежние подключения",
    clusterUnconfirmed: "Кластер не подтверждён",
    checkWriteConnection: "Проверить подключение ещё раз",
    terminalCount: {
      one: "{n} оболочка",
      few: "{n} оболочки",
      many: "{n} оболочек",
      other: "{n} оболочки",
    },
    active: "активных: {n}",
  },
  checks: {
    tab: "Проверка сети",
    title: "Проверить гипотезу из пода",
    lede: "Проверка идёт из сети самого пода, а не с этой машины: разрешается ли имя, отвечает ли порт.",
    fromContainer: "Из контейнера",
    dns: "Адрес по имени",
    tcp: "Подключиться к",
    run: "Запустить",
    running: "Опрашиваем под…",
    failed: "Проверка не запустилась: {error}",
    answers: "Ответы",
    resolved: "{name} разрешается в {addresses}",
    notResolved: "{name} отсюда не разрешается",
    notResolvedNxdomain:
      "{name} отсюда не разрешается: резолвер ответил NXDOMAIN, такого имени нет",
    connected: "{address} принимает соединение отсюда",
    refused: "{address} отсюда не отвечает",
    noTool: "В образе нечем спросить (пробовали {tried})",
    ranInContainer: "в собственном контейнере пода",
    ranInCopy:
      "в копии пода на {image}, {deleted} ({pod}). У копии нет меток пода, поэтому NetworkPolicy, выбирающая под по меткам, на неё не действовала",
    copyDeleted: "после удалена",
    copyNotDeleted: "удаление не подтверждено",
    unanswered: "Проверка завершилась, не сообщив результат",
    unansweredBy:
      "{tool} завершился, не сообщив результат, поэтому это не ответ о кластере",
    unansweredExit:
      "{tool} завершился с кодом {code} и не напечатал ответа, который можно прочитать, поэтому это не ответ о кластере",
    answeredWith: "ответил {tool}",
    runFromCopy: "Запустить из копии",
    copyImage: "Образ для копии",
    copyNote:
      "Копия получает то же пространство имён, DNS-политику и ServiceAccount, но не метки: NetworkPolicy, выбирающая под по меткам, на копию не действует. Копия удаляется, как только ответ получен.",
    whatItSaid: "Что напечатало",
    containerCannotAnswer:
      "{container} не может принять exec: {why}. «Запустить» создаст копию пода без его меток, спросит из неё и удалит её, когда ответ получен.",
    runsAsExec:
      "«Запустить» выполняет exec в контейнер {container}, как kubectl exec, и ничего не создаёт в кластере.",
  },
  topology: {
    title: "Топология",
    canvasLabel: "Карта кластера",
    litEdges: "Связи {name}",
    layoutFailed:
      "Карту не удалось разложить, поэтому на ней может не хватать объектов: {said}",
    expandGroup: "Развернуть {name}",
    collapseGroup: "Свернуть {name}",
    nodeKeys:
      "Enter открывает страницу объекта, пробел открывает боковую панель",
    verbOwns: "владеет",
    verbSelects: "выбирает",
    verbUses: "использует",
    verbRoutes: "направляет",
    verbAttaches: "подключён к",
    verbRunsOn: "работает на",
    verbBinds: "привязан к",
    verbGoverns: "действует на",
    verbDelivers: "доставляет",
    deliveryUnread: "Не прочитано, кто доставил эти объекты: {said}",
    routesUnread:
      "Не прочитаны маршруты, которые ведут к этим Services инструменты вендоров: {said}",
    notRead: "не прочитано",
    missing: "отсутствует",
    noPolicyBadge: "без политик",
    policyPartlyBadge: "без политик: {n} из {total}",
    policyUnknownBadge: "политики неизвестны",
    noAppLabel: "{namespace} · без метки приложения",
    refusedWhole: "Отказано: в {namespace} ничего не удалось прочитать. {said}",
    nothingDrawn: "Рисовать нечего",
    kindsNotRead: "Здесь не прочитано: {kinds}",
    moreRelations: "+{n}",
    ownerlessPods: "Поды без владельца",
    kindsTitle: "Виды на карте",
    usedOf: "используется {used} из {of}",
    used: "используется {used}",
    readingSyncing: "ещё читается",
    readingOnlyIn: "прочитано только в {namespaces}",
    readingRefused: "кластер отказал",
    readingFailed: "нет ответа",
    readingStale: "на {time}: чтение прервалось",
    readingNotServed: "не установлено",
    readingQueued: "ждёт очереди: слишком много видов для слежения сразу",
    readingUnserved: "этот кластер его не обслуживает",
    groupNamespace: "По пространствам имён",
    groupApp: "По приложениям",
    hiddenKinds: "скрыто: {kinds}",
    policies: "Политики",
    searchPlaceholder: "Найти на карте (/)",
    fit: "Вписать карту в окно",
    exportImage: "Сохранить картинку",
    exported: "Карта сохранена в {path}",
    exportFailed: "Не удалось сохранить карту",
    failed: "Не удалось прочитать карту: {said}",
    stopped:
      "Карта перестала обновляться и показывает то, что прочитала последним: {said}",
    edgesAbsent: "Связи с {kinds} здесь не нарисованы: они не прочитаны.",
    notLookedLine: "{state}: {kinds}",
    clusterSaid: "Что ответил кластер",
    verdictsUnread:
      "Не удалось прочитать {kinds}, поэтому маршруты и Gateway нарисованы непроверенными: {said}",
    otherEngines:
      "{kinds} здесь действует, но не нарисован: нагрузку, которую не выбирает ни одна NetworkPolicy, может держать он.",
    noMatch: "На карте нет ничего с таким именем",
    stillListing: "Ещё читается: {kinds}",
    nothingToDraw:
      "Рисовать нечего в {scope}: нет ни маршрутов, ни Services, ни нагрузок.",
    outsideScope:
      "{namespaces}: не прочитано, это пространство имён вне области карты, поэтому здесь только то, на что ссылаются из неё",
    shareStillOpening:
      "Карта ещё открывалась: в ней ещё ничего не было прочитано.",
    shareStillDrawing:
      "Карта ещё рисовалась: здесь только группы, прочитанные к этому моменту.",
    shareGroup: "Группа",
    shareHolds: "Что в ней",
  },
  audit: {
    passed: "Проверка завершена. В проверенных объектах проблем нет.",
    noneChecked: "В выбранной области не проверено ни одного объекта.",
    partialPass: "Проблем пока не найдено. Часть проверок не завершена.",
    checkingObjects: "Проверяем объекты в выбранной области…",
    title: "Аудит",
    caption:
      "Шаблоны подов и конфигурация, сверенные с Pod Security Standards и общепринятой практикой. Сверяется то, что объявлено: admission-вебхук может изменить то, что запускается. Отсюда в кластере ничего не меняется.",
    byRule: "По правилам",
    byObject: "По объектам",
    grouping: "Группировать находки",
    rule: "Правило",
    severity: "Важность",
    category: "Категория",
    standard: "Стандарт",
    objects: "Объекты",
    findings: "Находки",
    everyCategory: "Все категории",
    everySeverity: "Любая важность",
    everyRule: "Все правила",
    high: "Высокая",
    medium: "Средняя",
    low: "Низкая",
    security: "Безопасность",
    reliability: "Надёжность",
    efficiency: "Эффективность",
    upgrade: "Обновление",
    baseline: "Baseline",
    restricted: "Restricted",
    checked: "Проверено: {list}",
    checkedKind: "{kind} {n}",
    notCheckedTitle: "Не проверено",
    notCheckedAcross: "{kind} по всему кластеру: {why}",
    notCheckedIn: "{kind} в {namespace}: {why}",
    blinds: "Без ответа остаются: {rules}",
    whyReading: "ещё читается",
    whyQueued:
      "ждёт наблюдения: открыто столько, сколько приложение себе позволяет",
    whyRefused: "отказано: {message}",
    whyFailed: "не удалось прочитать: {message}",
    whyNotAudited: "этот вид Аудит не читает",
    whyAdmitted:
      "поды проходят через {webhooks}, а они могут добавить контейнеры, которых нет в шаблоне",
    whyUnserved: "кластер этот вид не обслуживает",
    whyNoPrometheus:
      "к кластеру не подключён Prometheus, а собственный счёт устаревших запросов API-сервера читается из него",
    whyNotScraped: "в подключённом Prometheus нет ни одной метрики API-сервера",
    whyNoUsage:
      "к кластеру не подключён Prometheus, а потребление нагрузки за сутки читается из него",
    whyNoSamples:
      "в подключённом Prometheus нет ни одного замера её подов за последние сутки",
    whyPeakUnread:
      "подключённый Prometheus вернул её среднее потребление за последние сутки, но не пик, а оценивается именно пик",
    whyNoSamplesCpu:
      "в подключённом Prometheus нет ни одного замера CPU её подов за последние сутки",
    whyNoSamplesMemory:
      "в подключённом Prometheus нет ни одного замера памяти её подов за последние сутки",
    whyPeakUnreadCpu:
      "подключённый Prometheus вернул её среднее потребление CPU за последние сутки, но не пик, а оценивается именно пик",
    whyPeakUnreadMemory:
      "подключённый Prometheus вернул её среднее потребление памяти за последние сутки, но не пик, а оценивается именно пик",
    whyYoung:
      "самый молодой её под запущен {age} назад, а пик оценивается по целым суткам",
    whyPartialCpu: {
      one: "в подключённом Prometheus за последние сутки есть пик CPU только {read} из {n} её пода, а пик оценивается по всем",
      few: "в подключённом Prometheus за последние сутки есть пик CPU только {read} из {n} её подов, а пик оценивается по всем",
      many: "в подключённом Prometheus за последние сутки есть пик CPU только {read} из {n} её подов, а пик оценивается по всем",
      other:
        "в подключённом Prometheus за последние сутки есть пик CPU только {read} из {n} её подов, а пик оценивается по всем",
    },
    whyPartialMemory: {
      one: "в подключённом Prometheus за последние сутки есть пик памяти только {read} из {n} её пода, а пик оценивается по всем",
      few: "в подключённом Prometheus за последние сутки есть пик памяти только {read} из {n} её подов, а пик оценивается по всем",
      many: "в подключённом Prometheus за последние сутки есть пик памяти только {read} из {n} её подов, а пик оценивается по всем",
      other:
        "в подключённом Prometheus за последние сутки есть пик памяти только {read} из {n} её подов, а пик оценивается по всем",
    },
    whyPartialBoth: {
      one: "в подключённом Prometheus за последние сутки пик CPU есть по {cpu} из {n} её пода, а пик памяти по {memory}, тогда как пик оценивается по всем",
      few: "в подключённом Prometheus за последние сутки пик CPU есть по {cpu} из {n} её подов, а пик памяти по {memory}, тогда как пик оценивается по всем",
      many: "в подключённом Prometheus за последние сутки пик CPU есть по {cpu} из {n} её подов, а пик памяти по {memory}, тогда как пик оценивается по всем",
      other:
        "в подключённом Prometheus за последние сутки пик CPU есть по {cpu} из {n} её подов, а пик памяти по {memory}, тогда как пик оценивается по всем",
    },
    whyYoungUndated:
      "неизвестно, когда запущены её поды, а пик оценивается по целым суткам",
    whyFolded:
      "её нет среди нагрузок, которые запрашивают больше всех и чьё потребление читается по одной",
    pickNamespaces:
      "Выберите в списке пространств имён те, что вам доступны, и они будут прочитаны по одному.",
    late: "{kind} {where}: как было прочитано в {since}, с тех пор наблюдение не работает.",
    lateAcross: "по всему кластеру",
    lateIn: "в {namespace}",
    nothingFound:
      "В {scope} сообщать не о чем: всё прочитанное сверено по {rules}.",
    rulesCount: {
      one: "{n} правилу",
      few: "{n} правилам",
      many: "{n} правилам",
      other: "{n} правилам",
    },
    nothingFoundPartly:
      "В прочитанных данных проблем не найдено. Часть проверок не завершена.",
    nothingMatches: "Под эти фильтры не подходит ни одна находка.",
    reading: {
      one: "{n} под без нагрузки, которую читает Аудит, ещё читается",
      few: "{n} пода без нагрузки, которую читает Аудит, ещё читаются",
      many: "{n} подов без нагрузки, которую читает Аудит, ещё читаются",
      other: "{n} пода без нагрузки, которую читает Аудит, ещё читаются",
    },
    unattributed: {
      one: "{n} под не проверен: его контроллер не удалось прочитать",
      few: "{n} пода не проверены: их контроллеры не удалось прочитать",
      many: "{n} подов не проверены: их контроллеры не удалось прочитать",
      other: "{n} пода не проверены: их контроллеры не удалось прочитать",
    },
    systemFold: {
      one: "Системные пространства имён и роли: {n} находка",
      few: "Системные пространства имён и роли: {n} находки",
      many: "Системные пространства имён и роли: {n} находок",
      other: "Системные пространства имён и роли: {n} находки",
    },
    systemShown: "Показаны системные пространства имён и роли",
    systemBack: "Вернуться к остальным",
    enforced: "{namespace} требует уровень Pod Security {level}",
    enforcedUnread:
      "Какие пространства имён требуют Pod Security, не прочитано: {why}",
    upgradeReading:
      "Обновление: ещё читаем Helm-релизы и тех, кто пишет через версии, которые удалит более новый Kubernetes",
    upgradeRead:
      "Обновление: прочитано в {time}, сверено с Kubernetes {server}",
    upgradeReadUnversioned: "Обновление: прочитано в {time}",
    usageNoSupplier:
      "Запросы и потребление: не сравнивались, к кластеру не подключён Prometheus",
    usageReading: "Запросы и потребление: ещё читаем потребление за сутки",
    usageFailed:
      "Запросы и потребление: потребление не удалось прочитать: {said}",
    usageRead:
      "Запросы и потребление: сравнены за последние {window}, так же, как на странице стоимости",
    helmRelease: "Helm-релиз",
    helmReleases: "Helm-релизы",
    deprecatedApi: "Устаревший API",
    deprecatedApis: "Устаревшие API",
    why: "Почему это важно",
    fix: "Как исправить",
    copyFix: "Скопировать",
    patchOnceReplaced:
      "Меняйте статус, только если get и replace успешно отработали для всех объектов. При ошибке устраните причину и повторите весь конвейер.",
    updateChart: "Обновите шаблоны чарта",
    copyYaml: "Скопировать YAML",
    copyStatusPatch: "Скопировать патч статуса",
    cliFilesUnread:
      "Не удалось узнать, в каких файлах kubeconfig этот кластер, поэтому в команде стоит FILES: {why}",
    objectsOf: {
      one: "{n} объект",
      few: "{n} объекта",
      many: "{n} объектов",
      other: "{n} объекта",
    },
    rulesCounted: {
      one: "{n} правило",
      few: "{n} правила",
      many: "{n} правил",
      other: "{n} правила",
    },
    findingsOf: {
      one: "{n} находка",
      few: "{n} находки",
      many: "{n} находок",
      other: "{n} находки",
    },
    uncheckedOf: {
      one: "{n} не проверен",
      few: "{n} не проверены",
      many: "{n} не проверены",
      other: "{n} не проверены",
    },
    showMore: "Показать ещё",
    tab: "Аудит",
    tabNone: "Ничего не найдено",
    sharedOnly: "Только {filters}.",
    rulesUnchecked: {
      one: "{n} правило не смогло проверить все объекты",
      few: "{n} правила не смогли проверить все объекты",
      many: "{n} правил не смогли проверить все объекты",
      other: "{n} правила не смогли проверить все объекты",
    },
    tabNonePartly: "В том, что удалось прочитать, ничего не найдено.",
    judgedOn: "Шаблон этого {kind} проверяется в составе {object}.",
    notCheckedHere: "Здесь не проверено",
    uncheckedLine: "{rule}: {kind} {where}, {why}",
    peekMore: {
      one: "и ещё {n} на вкладке «Аудит»",
      few: "и ещё {n} на вкладке «Аудит»",
      many: "и ещё {n} на вкладке «Аудит»",
      other: "и ещё {n} на вкладке «Аудит»",
    },
    peekUnchecked: {
      one: "{n} правило здесь не удалось проверить; почему, сказано на вкладке «Аудит»",
      few: "{n} правила здесь не удалось проверить; почему, сказано на вкладке «Аудит»",
      many: "{n} правил здесь не удалось проверить; почему, сказано на вкладке «Аудит»",
      other:
        "{n} правила здесь не удалось проверить; почему, сказано на вкладке «Аудит»",
    },
    couldNotRead: "Аудиту не удалось прочитать кластер: {error}",
    noneOpen:
      "Выберите строку, чтобы увидеть, почему это важно и как исправить.",
    thePod: "под",
    container: "контейнер {name}",
    initContainer: "init-контейнер {name}",
    ephemeralContainer: "эфемерный контейнер {name}",
    wSet: "{at}: {field} = {value}",
    wUnset: "{at}: не задано {field}",
    wVolume: "том {volume} имеет тип {source}",
    wHostPath: "том {volume} монтирует {path} с узла",
    wSocket: "том {volume} монтирует {path}, где лежит {socket}",
    wEnvLiteral:
      "{at} задаёт {variable} значением прямо в шаблоне; имя похоже на секрет",
    wKey: "ключ {key} хранит закрытый ключ, {net}",
    netContent: "судя по содержимому",
    netName: "судя по имени",
    netDeclared: "как объявляет его тип",
    netHelm: "внутри релиза Helm, который там хранится",
    wImage: "{at} запускает {image}, где версия не закреплена",
    wReplicas: {
      one: "держит {n} реплику",
      few: "держит {n} реплики",
      many: "держит {n} реплик",
      other: "держит {n} реплики",
    },
    wReplicasBy: {
      one: "автомасштабирование {autoscaler} держит не меньше {n} реплики",
      few: "автомасштабирование {autoscaler} держит не меньше {n} реплик",
      many: "автомасштабирование {autoscaler} держит не меньше {n} реплик",
      other: "автомасштабирование {autoscaler} держит не меньше {n} реплики",
    },
    wBudget: "нужно здоровых: {required}, выбрано: {selected}",
    wTokenPod: "под задаёт automountServiceAccountToken: true",
    wTokenAccount:
      "ServiceAccount default задаёт automountServiceAccountToken: true",
    wTokenDefault:
      "ни под, ни ServiceAccount default не отключают монтирование токена",
    wSubject: "выдаёт {role} субъекту {kind} {name}",
    wSubjectIn: "выдаёт {role} субъекту {kind} {name} в {namespace}",
    wWildcard: "разрешает любое действие с любым ресурсом групп API {groups}",
    wCoreGroup: "core",
    wRange: "масштабирует от {min} до {max}",
    wTarget: "масштабирует {kind} {name}, которого нет",
    wPods: {
      one: "здесь работает {n} под, а NetworkPolicy в пространстве имён нет",
      few: "здесь работают {n} пода, а NetworkPolicy в пространстве имён нет",
      many: "здесь работают {n} подов, а NetworkPolicy в пространстве имён нет",
      other: "здесь работают {n} пода, а NetworkPolicy в пространстве имён нет",
    },
    wTrafficService: "Service {name} отправляет ему трафик",
    wTrafficNone: "ни один Service не отправляет ему трафик",
    wTrafficUnread: "отправляет ли ему трафик Service, не прочитано: {why}",
    wRevision:
      "следующее обновление Helm соберёт из ревизии {revision}, {status}",
    wStoredGone:
      "{kind} {name} сохранён как {api}, а Kubernetes {removed} эту версию уже не обслуживает",
    wStoredUnserved:
      "{kind} {name} сохранён как {api}, а этот кластер такую версию не обслуживает",
    wStoredDue:
      "{kind} {name} сохранён как {api}, а Kubernetes {removed} перестанет эту версию обслуживать",
    wWritten:
      "{manager} последний раз записал его через {api} в {time}, а Kubernetes {removed} перестанет эту версию обслуживать",
    wWrittenUndated:
      "{manager} последний раз записал его через {api}, а Kubernetes {removed} перестанет эту версию обслуживать",
    wDeprecatedWarned:
      "версия {version} обслуживается и помечена устаревшей: {warning}",
    wDeprecatedQuiet:
      "версия {version} обслуживается и помечена устаревшей, без собственного предупреждения",
    wStoredAs:
      "объекты {kind} записываются как {storage}, а храниться могут ещё и как {stored}",
    wStoredAsOnly: "объекты {kind} записываются как {storage}",
    wStoredAsUnknown: "объекты {kind} могут храниться как {stored}",
    wRequested:
      "API-сервер обслуживал его с момента запуска, а Kubernetes {removed} перестанет его обслуживать",
    wRequestedUndated:
      "API-сервер обслуживал его с момента запуска и не называет выпуск, который его удалит",
    wRequestedToday: {
      one: "{n} запрос за последние сутки",
      few: "{n} запроса за последние сутки",
      many: "{n} запросов за последние сутки",
      other: "{n} запроса за последние сутки",
    },
    wRequestedTodayNone: "за последние сутки запросов не было",
    wOverRequested:
      "{resource}: пик {peak} при запросе {requested}, за последние сутки",
    wOverRequestedAtMost:
      "{resource}: пик не больше {peak} при запросе {requested}, за последние сутки",
    wCpu: "CPU",
    wMemory: "Память",
    pssHostProcess: "Запускается как HostProcess Windows",
    pssHostProcessWhy:
      "Контейнер HostProcess работает с правами самого узла Windows. Профиль Baseline это запрещает.",
    pssHostNamespaces: "Делит пространства имён узла",
    pssHostNamespacesWhy:
      "С hostNetwork, hostPID или hostIPC под видит сеть, процессы или общую память узла и достаёт туда, куда другим подам нельзя. Профиль Baseline запрещает все три.",
    pssPrivileged: "Запускает привилегированный контейнер",
    pssPrivilegedWhy:
      "У привилегированного контейнера есть все capabilities и устройства узла: выбраться из него значит захватить узел. Профиль Baseline это запрещает.",
    pssCapabilities: "Добавляет capabilities сверх набора Baseline",
    pssCapabilitiesWhy:
      "Capabilities вроде SYS_ADMIN или NET_ADMIN дают контейнеру полномочия ядра, которые почти равны root на узле. Профиль Baseline разрешает короткий список.",
    pssHostPath: "Монтирует каталог узла",
    pssHostPathWhy:
      "Том hostPath читает и пишет собственные файлы узла: контейнер, который туда пишет, может изменить узел и данные других подов. Профиль Baseline это запрещает.",
    pssHostPorts: "Занимает порт узла",
    pssHostPortsWhy:
      "hostPort привязывает под к одному порту его узла: две реплики не уживутся на одном узле, а порт открыт мимо любой NetworkPolicy. Профиль Baseline этого не допускает.",
    pssHostProbes: "Проверки или хуки обращаются к другому хосту",
    pssHostProbesWhy:
      "Проверка или lifecycle-хук с полем host заставляет kubelet слать запросы с узла по адресу, который выбрал под. Профиль Baseline этого не допускает с Kubernetes 1.34.",
    pssApparmor: "Отключает AppArmor",
    pssApparmorWhy:
      "Профиль AppArmor среды выполнения по умолчанию ограничивает, что контейнер может делать на хосте, а Unconfined его снимает. Профиль Baseline разрешает RuntimeDefault или профиль Localhost.",
    pssSelinux: "Задаёт свой тип, пользователя или роль SELinux",
    pssSelinuxWhy:
      "Метки SELinux решают, к чему контейнер может прикоснуться на хосте, а свой тип, пользователь или роль могут это снять. Профиль Baseline разрешает только типы для контейнеров.",
    pssProcMount: "Снимает маску с /proc",
    pssProcMountWhy:
      "Стандартное монтирование /proc скрывает от контейнера часть состояния ядра, а Unmasked её показывает. Профиль Baseline требует Default.",
    pssSeccompUnconfined: "Отключает seccomp",
    pssSeccompUnconfinedWhy:
      "Seccomp фильтрует системные вызовы контейнера, а Unconfined разрешает их все. Профиль Baseline это запрещает.",
    pssSysctls: "Задаёт небезопасный sysctl",
    pssSysctlsWhy:
      "sysctl вне безопасного набора меняет ядро для всех подов узла, а не только для этого. Профиль Baseline разрешает только безопасный набор, и он растёт с версией Kubernetes.",
    pssVolumeTypes: "Использует тип тома вне набора Restricted",
    pssVolumeTypesWhy:
      "Профиль Restricted разрешает тома ConfigMap, CSI, downwardAPI, emptyDir, ephemeral, PersistentVolumeClaim, projected и Secret; остальные выходят за то, что даёт поду его собственная заявка.",
    pssPrivilegeEscalation: "Разрешает повышение привилегий",
    pssPrivilegeEscalationWhy:
      "Пока allowPrivilegeEscalation не false, процесс может получить больше прав, чем у родителя, через setuid-файл. Профиль Restricted требует false.",
    pssRunAsNonRoot: "Не требует запуска не от root",
    pssRunAsNonRootWhy:
      "Без runAsNonRoot: true контейнер может работать от root, и побег оказывается root на узле. С явным false эту проверку не делает никто. Профиль Restricted требует true; если контейнеру задан пользователь 0, это отдельная находка.",
    pssRunAsUserRoot: "Запускается от пользователя 0",
    pssRunAsUserRootWhy:
      "runAsUser: 0 означает root, заданный нарочно. Профиль Restricted это запрещает.",
    pssSeccompRequired: "Не задаёт профиль seccomp",
    pssSeccompRequiredWhy:
      "Без профиля системные вызовы контейнера не фильтруются, если узел не применяет профиль сам. Профиль Restricted требует RuntimeDefault или профиль Localhost.",
    pssDropCapabilities: "Оставляет capabilities Linux",
    pssDropCapabilitiesWhy:
      "Контейнер стартует с capabilities среды выполнения по умолчанию. Профиль Restricted требует сбросить ALL и вернуть не больше NET_BIND_SERVICE.",
    runtimeSocket: "Монтирует сокет среды выполнения контейнеров",
    runtimeSocketWhy:
      "Кто может говорить с сокетом среды выполнения, тот запускает на узле любой контейнер, привилегированный и с любым монтированием: владеть сокетом значит владеть узлом.",
    configMapPrivateKey: "Хранит закрытый ключ в ConfigMap",
    configMapPrivateKeyWhy:
      "ConfigMap не Secret: ключ прочитает любой, кто читает ConfigMap в этом пространстве имён, а инструменты показывают ConfigMap открытым текстом. Приложение значение не показывает.",
    envSecretLiteral: "Пишет похожее на секрет значение в шаблон",
    envSecretLiteralWhy:
      "Имя переменной похоже на секрет, а значение записано прямо в шаблоне: его прочитает любой, кто читает нагрузку, и его хранит каждая ревизия. Secret, на который ссылается valueFrom, держит его вне шаблона. Имя служит лишь подсказкой, значение приложение не читает.",
    writableRootFilesystem: "Корневая файловая система доступна для записи",
    writableRootFilesystemWhy:
      "На записываемой корневой файловой системе тот, кто попал в контейнер, может подменить его программы и оставить свои. readOnlyRootFilesystem: true и emptyDir там, где нужно писать, это предотвращают.",
    clusterAdminBinding: "Привязывает cluster-admin",
    clusterAdminBindingWhy:
      "cluster-admin может что угодно с любым объектом. Сама Kubernetes привязывает эту роль только к группе system:masters; у любого другого субъекта весь кластер отделяет один украденный токен, а группа вроде system:authenticated отдаёт её всем.",
    wildcardRole: "Разрешает любое действие с любым ресурсом",
    wildcardRoleWhy:
      "Роль с * в глаголах и * в ресурсах даёт всё, что есть в её группах сейчас, и всё, что поставят в них потом. Если среди групп есть группа самого RBAC (* или rbac.authorization.k8s.io), это и право раздавать права.",
    defaultServiceAccountToken: "Монтирует токен ServiceAccount default",
    defaultServiceAccountTokenWhy:
      "Поды под ServiceAccount default делят одну учётную запись, а смонтированный токен служит пропуском к API-серверу в каждом из них. Поду, который не обращается к API, токен не нужен.",
    namespaceWithoutNetworkPolicy: "В пространстве имён нет NetworkPolicy",
    namespaceWithoutNetworkPolicyWhy:
      "Без NetworkPolicy каждый под здесь принимает трафик от любого пода кластера. Политика, которая по умолчанию запрещает, ограничивает, куда дотянется один взломанный под.",
    noReadinessProbe: "Нет проверки готовности",
    noReadinessProbeWhy:
      "Без readiness-проверки под готов сразу после старта: Service шлёт ему запросы раньше, чем он может ответить, а выкатка идёт дальше раньше, чем новая версия заработала. Дороже там, где трафик поду шлёт Service.",
    noLivenessProbe: "Нет проверки живости",
    noLivenessProbeWhy:
      "Без liveness-проверки процесс, который завис и не завершился, никогда не перезапускается.",
    imageTagLatest: "Версия образа не закреплена",
    imageTagLatestWhy:
      "latest или отсутствие тега тянут то, что запушили последним: два пода одной нагрузки могут работать на разном коде, а откат ничего не восстанавливает.",
    singleReplica: "Одна реплика",
    singleReplicaWhy:
      "С одной репликой каждая выкатка, вывод узла из работы или падение означают простой.",
    noDisruptionBudget: "Нет PodDisruptionBudget",
    noDisruptionBudgetWhy:
      "Без бюджета вывод узла из работы может выселить все реплики разом.",
    budgetBlocksDisruption:
      "PodDisruptionBudget не разрешает ни одного выселения",
    budgetBlocksDisruptionWhy:
      "Он требует, чтобы все выбранные поды оставались здоровыми, поэтому даже когда все работают, лишнего нет: вывод узла из работы будет ждать его вечно.",
    noSpread: "Все реплики могут оказаться на одном узле",
    noSpreadWhy:
      "Без topologySpreadConstraints и pod anti-affinity планировщик может поставить все реплики на один узел, и потеря узла унесёт их все.",
    noMemoryLimit: "Нет лимита памяти",
    noMemoryLimitWhy:
      "Контейнер без лимита памяти может занять память узла, пока ядро кого-нибудь не убьёт, и это может быть другой под.",
    autoscalerPinned: "Автомасштабирование не может масштабировать",
    autoscalerPinnedWhy:
      "Нижняя граница равна верхней, поэтому оно ничего не масштабирует: число реплик закреплено, хотя кластер говорит, что оно автоматическое.",
    autoscalerTargetMissing: "Цели автомасштабирования нет",
    autoscalerTargetMissingWhy:
      "Оно масштабирует нагрузку, которой нет, и не масштабирует ничего. Обычно нагрузку переименовали или удалили.",
    noCpuRequest: "Нет запроса CPU",
    noCpuRequestWhy:
      "Без запроса CPU планировщик размещает под так, будто процессор ему не нужен, а при нехватке он получает его меньше всех.",
    noMemoryRequest: "Нет запроса памяти",
    noMemoryRequestWhy:
      "Без запроса памяти планировщик размещает под так, будто память ему не нужна, а когда её на узле не хватает, его выселяют одним из первых.",
    requestsAboveUsage: "Запрашивает намного больше, чем потребляет",
    requestsAboveUsageWhy:
      "За последние сутки её пик не дошёл и до половины запроса, а именно так страница стоимости отмечает нагрузку с завышенным запросом. Планировщик откладывает для неё на узле весь запрос, и на остаток нельзя поставить другой под, хотя оплачивается он в любом случае; свободный CPU могут временно занять всплески других подов. Снизьте запрос ближе к пику, оставив запас на пики, которых за эти сутки не было.",
    removedApiInHelmRelease:
      "Helm-релиз хранит версию API, которую Kubernetes удаляет",
    removedApiInHelmReleaseWhy:
      "Перед каждым обновлением Helm заново собирает объекты развёрнутой ревизии из сохранённого манифеста. Если этот кластер такую версию уже не обслуживает, `helm upgrade` падает, пока манифест не переведут на замену: для версий, которые удалил сам Kubernetes, это делает плагин mapkubeapis, для версий пользовательских ресурсов нужен свой файл соответствий. Версия, которую удалит более новый Kubernetes, сломает обновление так же, как только кластер на него перейдёт. Чарт тоже нужно поправить, иначе следующее обновление снова сохранит старую версию.",
    deprecatedApiWriter:
      "Запись через версию API, которую удалит более новый Kubernetes",
    crdVersionDeprecated:
      "Версия пользовательского ресурса помечена устаревшей",
    crdVersionDeprecatedWhy:
      "CRD всё ещё обслуживает эту версию и называет её устаревшей, значит, оператор, которому она принадлежит, собирается её убрать. Манифесты и клиенты, которые её используют, сломаются, когда её уберут. А пока объекты могут храниться в этой версии, CRD не может от неё отказаться вовсе: сначала объекты нужно перезаписать в версии хранения и убрать старую версию из status.storedVersions.",
    deprecatedApiRequested:
      "API-сервер всё ещё получает запросы к устаревшему API",
    deprecatedApiRequestedWhy:
      "Это собственный счёт API-сервера, apiserver_requested_deprecated_apis, прочитанный из Prometheus: с момента запуска сервера какой-то клиент запрашивал эту устаревшую версию. В отличие от манифеста, это клиент, который работает сейчас. Он перестанет работать в тот день, когда кластер перейдёт на выпуск, где этой версии нет.",
    deprecatedApiWriterWhy:
      "В managedFields записано, через какую версию API каждый клиент последний раз писал объект. Клиент, который всё ещё пишет через эту версию, перестанет работать в тот день, когда кластер перейдёт на Kubernetes без неё. До этого переведите манифесты или код клиента на замену.",
  },
  changes: {
    title: "Изменения",
    range: "Период",
    last24h: "Последние 24 часа",
    explained:
      "Одна шкала времени для всего, что менялось: ревизии контроллера, история инструмента, который доставляет изменения, история Helm, то, что приложение записало об объекте, пока было подключено, и события кластера о нём. Там, где приложение не наблюдало, на шкале остаётся пропуск.",
    clusterExplained:
      "Что приложение видело в кластере, пока было подключено, и события кластера, в том порядке, в каком они происходили. Пропуск на шкале значит, что в это время приложение не наблюдало: изменения за тот отрезок неизвестны, а события из него есть только те, что кластер ещё хранил, когда приложение снова подключилось.",
    notObserved: "Не наблюдали с {from} по {to}",
    notObservedStill: "Не наблюдаем с {from}",
    notObservedBrief: {
      one: "Не наблюдали {n} секунду в {at}",
      few: "Не наблюдали {n} секунды в {at}",
      many: "Не наблюдали {n} секунд в {at}",
      other: "Не наблюдали {n} секунды в {at}",
    },
    outsideScope:
      "С {from} по {to} следили за другими пространствами имён, а за этим нет",
    watchedQuiet: "С {from} по {to} наблюдали: здесь ничего не менялось",
    watchedSpan: "С {from} по {to} наблюдали",
    watchedSpanBrief: {
      one: "Наблюдали {n} секунду в {at}",
      few: "Наблюдали {n} секунды в {at}",
      many: "Наблюдали {n} секунд в {at}",
      other: "Наблюдали {n} секунды в {at}",
    },
    watchedQuietBrief: {
      one: "Наблюдали {n} секунду в {at}: здесь ничего не менялось",
      few: "Наблюдали {n} секунды в {at}: здесь ничего не менялось",
      many: "Наблюдали {n} секунд в {at}: здесь ничего не менялось",
      other: "Наблюдали {n} секунды в {at}: здесь ничего не менялось",
    },
    outsideScopeBrief: {
      one: "В течение {n} секунды ({at}) следили за другими пространствами имён, а за этим нет",
      few: "В течение {n} секунд ({at}) следили за другими пространствами имён, а за этим нет",
      many: "В течение {n} секунд ({at}) следили за другими пространствами имён, а за этим нет",
      other:
        "В течение {n} секунды ({at}) следили за другими пространствами имён, а за этим нет",
    },
    outsideScopeStill:
      "С {from} следим за другими пространствами имён, а за этим нет",
    partScope:
      "С {from} по {to} следили только за {watched}, а за {missed} нет",
    partScopeBrief: {
      one: "В течение {n} секунды ({at}) следили только за {watched}, а за {missed} нет",
      few: "В течение {n} секунд ({at}) следили только за {watched}, а за {missed} нет",
      many: "В течение {n} секунд ({at}) следили только за {watched}, а за {missed} нет",
      other:
        "В течение {n} секунды ({at}) следили только за {watched}, а за {missed} нет",
    },
    partScopeStill: "С {from} следим только за {watched}, а за {missed} нет",
    partAll:
      "С {from} по {to} следили только за {watched}, а за остальными пространствами имён нет",
    partAllBrief: {
      one: "В течение {n} секунды ({at}) следили только за {watched}, а за остальными пространствами имён нет",
      few: "В течение {n} секунд ({at}) следили только за {watched}, а за остальными пространствами имён нет",
      many: "В течение {n} секунд ({at}) следили только за {watched}, а за остальными пространствами имён нет",
      other:
        "В течение {n} секунды ({at}) следили только за {watched}, а за остальными пространствами имён нет",
    },
    partAllStill:
      "С {from} следим только за {watched}, а за остальными пространствами имён нет",
    revisionNumber: "ревизия {n}",
    revisionCurrent: "текущая",
    revisionOldest: "самая старая из известных; сравнивать не с чем",
    sameTemplate: "тот же шаблон, что и в предыдущей ревизии",
    comparedUnchangedRestUnread:
      "в image, env, envFrom, ports, resources, readinessProbe, livenessProbe, startupProbe и аннотациях с контрольной суммой изменений нет; остальной шаблон сравнить не удалось",
    otherFieldsDiffer: {
      one: "отличается {n} другое поле",
      few: "отличаются {n} других поля",
      many: "отличаются {n} других полей",
      other: "отличаются {n} других поля",
    },
    moreOtherFields: {
      one: "и ещё {n}",
      few: "и ещё {n}",
      many: "и ещё {n}",
      other: "и ещё {n}",
    },
    templateUnread:
      "шаблон этой ревизии или предыдущей не прочитан, поэтому неизвестно, что изменилось",
    revisionsMissing: {
      one: "{n} ревизии между ними на кластере больше нет",
      few: "{n} ревизий между ними на кластере больше нет",
      many: "{n} ревизий между ними на кластере больше нет",
      other: "{n} ревизий между ними на кластере больше нет",
    },
    readopted:
      "снова взята откатом: на шкале момент, когда объект создан, а не когда стал текущим",
    changeCause: "kubernetes.io/change-cause",
    fieldContainer: "контейнер",
    added: "добавлен",
    removed: "убран",
    delivered: "{owner} применил {revision}",
    deliveredFrom: "из {from}",
    helmRevision: "Ревизия Helm {n}: {chart}",
    journalCreated: "{kind} появился",
    objectCreated: "создан; всё, что было раньше, к нему не относится",
    journalDeleted: "{kind} исчез",
    journalSeenAtRelist:
      "Замечено, когда список прочитали заново: изменение произошло раньше этого момента, а не в него.",
    journalUnplaced:
      "Записано под этим именем, когда проверить, какой это кластер, не удалось: может быть от другого кластера с тем же именем.",
    sinceMarker: "с момента, когда сделали ссылку",
    sinceNothing: "На этой шкале ничего с {when}.",
    nothingRecordedSince:
      "С {since} изменений не записано: ни один из {kinds}, за которыми здесь следит приложение, не был создан, удалён, масштабирован или изменён.",
    revisionsUnread: "Ревизии не прочитаны: {reason}",
    historyUnread: "История {owner} не прочитана: {reason}",
    helmUnread: "История Helm для {release} не прочитана: {reason}",
    nothingInWindow: "На этой шкале в окне ничего нет.",
    notWatchingNow: "Сейчас за этим кластером не следим.",
    watchDown: "Наблюдение прервалось в {since}: {why}",
    watchAgain: "Следить снова",
    watchingNow: "Наблюдаем с {since}",
    earlierRows:
      "Изменения до {since} приложение записало, когда наблюдало с {from} по {to}; события взяты из записей самого кластера",
    kindsCount: {
      one: "{n} вид",
      few: "{n} вида",
      many: "{n} видов",
      other: "{n} вида",
    },
    unwatchedRefused: "{kinds} не отслеживаются {where}: кластер отказал",
    unwatchedRefusedThen: "{kinds} не отслеживались {where}: кластер отказал",
    deliveriesUnread: "Не удалось прочитать, кто это доставляет: {reason}",
    claimedOwner:
      "{owner} не перечисляет этот объект; на объекте только метка с его именем",
    moreRows: {
      one: "ещё {n} строка не нарисована",
      few: "ещё {n} строки не нарисованы",
      many: "ещё {n} строк не нарисовано",
      other: "ещё {n} строк не нарисовано",
    },
    valueNotKeptChanged: "изменено (значения не сохраняются)",
    valueNotKeptAdded: "добавлено (значения не сохраняются)",
    valueNotKeptRemoved: "удалено (значения не сохраняются)",
    nameOnlyGeneration:
      "изменён: generation {from} → {to}. Виден только по имени: что именно изменилось, не видно.",
    moreFields: {
      one: "и ещё {n} поле",
      few: "и ещё {n} поля",
      many: "и ещё {n} полей",
      other: "и ещё {n} поля",
    },
    showAll: "Всё",
    showChanges: "Только изменения",
    showWarnings: "Только предупреждения",
    showRefused: "{kinds}: кластер отказал, не отслеживаются",
    letGoChanges:
      "Более старые изменения удалены, чтобы не превысить лимит; хранятся с {at}",
    letGoWarnings:
      "Более старые предупреждения удалены, чтобы не превысить лимит; хранятся с {at}",
    letGoNormal:
      "Более старые события Normal удалены, чтобы не превысить лимит; хранятся с {at}",
    letGoCleared: "Записи до {at} удалены в настройках",
    keptNowhere:
      "Хранится только до закрытия приложения: на этом компьютере нет папки для данных.",
    keptSessionOnly:
      "Хранится только до закрытия приложения: сохранение между запусками выключено в настройках.",
    keptFailed:
      "Не удалось сохранить историю изменений на диск: {error}. Записи этого сеанса есть только в памяти.",
    keptUnreadable: {
      one: "{n} сохранённую запись не удалось прочитать, она пропущена.",
      few: "{n} сохранённые записи не удалось прочитать, они пропущены.",
      many: "{n} сохранённых записей не удалось прочитать, они пропущены.",
      other: "{n} сохранённых записи не удалось прочитать, они пропущены.",
    },
    metaSince:
      "Остальные виды видны только по имени, читаются с {since}: создание, удаление и новый generation, если объектом не владеет контроллер",
    metaNotNow:
      "Остальные виды видны только по имени, и сейчас они не читаются",
    noWarningsInWindow: "За это время предупреждений не записано.",
    openTimeline: "Его изменения с этого момента",
    readingKept: "Читаем сохранённое…",
    olderNotRead: "Изменения до {at} для этого файла не прочитаны.",
    readFailed: "Не удалось прочитать историю изменений: {reason}",
    identityUnsettled:
      "Записи, сохранённые под этим именем, могут быть от другого кластера с тем же именем: подключение менялось при каждой проверке, какой это кластер.",
    identityUnknown:
      "Записи, сохранённые под этим именем, могут быть от другого кластера с тем же именем: проверить, какой это кластер, не удалось ({reason}).",
    loadOlder: "Более старые записи",
  },
  traffic: {
    title: "Трафик",
    canvasLabel: "Потоки между нагрузками",
    sources: "Источники",
    fit: "Вписать карту",
    searchPlaceholder: "Найти нагрузку…",
    integrationsLink: "Подключить Prometheus",
    setupWindow: "История трафика через Prometheus",
    absent:
      "Подключите Prometheus с метриками хотя бы одного из этих источников.",
    setupLive: "Трафик в реальном времени без Prometheus",
    checking: "Проверяем подключённый Prometheus…",
    unreachable: "Prometheus по адресу {endpoint} не ответил: {reason}",
    looking: "Ищем ряды потоков в {endpoint}…",
    noSource:
      "В {endpoint} нет рядов Istio, Hubble, Beyla или Caretta. Что нужно каждому источнику, написано рядом с ним.",
    reading: "Читаем потоки из {endpoint}…",
    failed: "Не удалось прочитать потоки из {endpoint}: {said}",
    lastFailed: "Последнее чтение не удалось ({said}); показано предыдущее.",
    needIstio: "Собирайте HTTP-запросы и объём TCP-трафика с прокси Istio.",
    needHubble: "Включите метрики Hubble в Cilium и добавьте метки нагрузок.",
    needBeyla: "Включите сетевые метрики в конфигурации Beyla.",
    needCaretta: "Запустите агент на каждом узле и настройте сбор его метрик.",
    needRelay:
      "Включите Relay в Cilium. Rubick покажет потоки через проброс порта.",
    modeWindow: "Окно",
    modeLive: "Вживую",
    lastMinute: "последняя минута",
    liveConnecting: "Подключаемся к Hubble Relay…",
    liveVia: "Вживую из Hubble Relay {namespace}/{service}, через Pod {pod}.",
    liveNotEnabled:
      "Hubble Relay в этом кластере не включён: ни у одного Service нет метки k8s-app=hubble-relay. Включите его через hubble.relay.enabled=true или cilium hubble enable --relay.",
    liveNotLooked: "Не удалось проверить, есть ли Hubble Relay: {said}",
    liveViaTls:
      "Вживую из Hubble Relay {namespace}/{service}, через Pod {pod}, по TLS с проверкой по его собственному CA.",
    liveMutualTls:
      "Hubble Relay в {namespace} требует сертификат от каждого клиента (взаимный TLS), а Rubick не берёт чужой.",
    liveCaUnread:
      "Hubble Relay в {namespace} отдаёт TLS, а CA для его проверки прочитать не удалось: {said}",
    liveNotVerified:
      "Сертификат Hubble Relay в {namespace} не проходит проверку по его собственному CA: {said}",
    liveNoCa:
      "Hubble Relay в {namespace} отдаёт TLS, а в {secret} нет ca.crt, чтобы его проверить.",
    liveNoPod: "За {namespace}/{service} нет ни одного готового пода.",
    liveRelayEnded: "Hubble Relay закрыл поток.",
    liveUnsubscribed: "Поток не начали слушать вовремя, и он остановлен.",
    liveFailed: "Не удалось прочитать Hubble Relay: {said}",
    liveLost: "Hubble сообщает: {lost} потеряно, не дойдя до relay.",
    liveWaiting:
      "{waiting} от Relay ждут, пока прочитаются их поды, и будут показаны после этого.",
    liveUntracked:
      "{untracked} не уместились в число пар, которые держатся одновременно, и не показаны.",
    liveUnreached:
      "Hubble Relay не достаёт до узлов {nodes}: потоки оттуда не приходят.",
    nothingOnReached:
      "{sources}: на узлах, до которых он достаёт, потоков в {scope} нет ({window}).",
    panelDenied: "запрещено: {policies}",
    readingByApp: "Так политики NetworkPolicy читает приложение, а не Hubble:",
    readingNoIngress: {
      one: "{held} выбирается политикой {policies}; ни одно её правило не пропускает {other}.",
      few: "{held} выбирается политиками {policies}; ни одно их правило не пропускает {other}.",
      many: "{held} выбирается политиками {policies}; ни одно их правило не пропускает {other}.",
      other:
        "{held} выбирается политиками {policies}; ни одно их правило не пропускает {other}.",
    },
    readingNoEgress: {
      one: "Исходящий трафик {held} ограничен политикой {policies}; ни одно её правило не пропускает его к {other}.",
      few: "Исходящий трафик {held} ограничен политиками {policies}; ни одно их правило не пропускает его к {other}.",
      many: "Исходящий трафик {held} ограничен политиками {policies}; ни одно их правило не пропускает его к {other}.",
      other:
        "Исходящий трафик {held} ограничен политиками {policies}; ни одно их правило не пропускает его к {other}.",
    },
    readingUnsettled:
      "{held} выбирается политиками {policies}, и одно из правил может пропускать {other}: решает порт или адрес, а их приложение здесь не читает.",
    readingNotSelected:
      "Ни одна NetworkPolicy не ограничивает входящий трафик {to} и исходящий {from}; чем Cilium его отбросил, политикой другого вида или своим режимом применения политик, приложение не читает.",
    readingUnread:
      "Политики NetworkPolicy на этом пути прочитать не удалось: {why}",
    readingUnreadBare:
      "Политики NetworkPolicy на этом пути прочитать не удалось.",
    readingOthers:
      "Здесь действуют и политики вида {kinds}, их приложение не читает.",
    readingOthersUnread:
      "Действуют ли здесь политики других механизмов, прочитать не удалось: {why}",
    panelL7Denied: "HTTP-запросы, отклонённые правилом L7: {v}/с",
    window5m: "последние 5 минут",
    window15m: "последние 15 минут",
    window1h: "последний час",
    measureRequests: "запросы",
    measureErrors: "ошибки",
    measureP50: "задержка p50",
    measureP95: "задержка p95",
    measureP99: "задержка p99",
    measureBytes: "байты",
    measureEvents: "события потоков",
    measureDrops: "отброшенные",
    railPresent: "найден",
    railAbsent: "рядов нет",
    railUnpaired: "ряды без источника и получателя",
    railFailed: "не удалось проверить: {said}",
    railConnecting: "подключаемся",
    railOff: "не включён",
    railStopped: "остановлен",
    measureFailed: "Не удалось прочитать показатель «{measure}»: {said}",
    coverage: "В меше {source} {of} здесь: {parts}.",
    coverageWhole: "{n} всеми подами",
    coveragePartly: "{n} частью подов",
    coverageNone: "{n} ни одним",
    nodeAgent:
      "{source} видит только узлы, где работает его агент; какие это узлы, здесь неизвестно.",
    nothingInWindow: "{sources}: потоков в {scope} нет ({window}).",
    notReadInWindow:
      "{sources}: потоки прочитать не удалось, поэтому неизвестно, были ли они.",
    cut: "Показаны {kept}: по очереди самые нагруженные по запросам, байтам, событиям потоков и отброшенным; ещё {cut} потише не показаны.",
    podsFailed:
      "Не удалось прочитать поды ({said}), поэтому имена, которые написали источники, не сопоставлены с нагрузками.",
    podsLabel: "поды",
    sourceFailed: "Не удалось проверить {source}: {said}",
    sourcePartly: "Часть чисел {source} прочитать не удалось: {said}",
    sourceUnread: "Потоки {source} прочитать не удалось: {said}",
    groupNotOnMap: "Нет на карте: только названо потоком",
    endAmbiguous: "это имя носят {kinds}",
    endNotListed: "названо потоком; в {namespace} такого нет",
    endPodsUnread: "названо потоком; поды в {namespace} прочитать не удалось",
    endService: "Service в {namespace}, а не нагрузка",
    endServiceNowhere: "сервис, названный источником, вне пространств имён",
    endNode: "узел",
    endAddress: "адрес, которого нет ни у одной нагрузки",
    endUnidentified: "источник не опознал",
    endRemote: "{namespace} в кластере {cluster} из того же меша",
    milliseconds: "{v} мс",
    cellNotRead: "не прочитано",
    cellNone: "нет",
    cellFrom: "по данным {source}",
    cellNotMeasured: "Не измеряется: {sources}",
    cellNotReadBy: "{source} не смог это прочитать",
    cellBelowHttp:
      "{sources}: эта пара видна только ниже HTTP, поэтому запросы, ошибки и задержки для неё не считаются.",
    cellFloor:
      "Не меньше этой доли: {source} считает только HTTP 5xx, а неудачный вызов gRPC отвечает кодом 200.",
    panelLabel: "Один поток",
    panelClose: "Закрыть",
    panelSeenBy: "Видят {sources}; линия и таблица показывают числа {source}.",
    panelCounted: "По подсчёту {source}:",
    panelNothing: "в этом окне ничего",
    panelRequests: "{v} запросов/с",
    panelErrors: "из них ошибки: {share} (5xx или gRPC, отличный от OK)",
    panelErrorsHttp:
      "из них HTTP 5xx: {share} (неудачный вызов gRPC отвечает кодом 200 и не учитывается)",
    panelBytes: "{v}",
    panelEvents: "{v} пересланных потоков/с",
    panelDrops: "{v} отброшенных/с",
    panelProtocols: "протоколы: {list}",
    panelBuckets: "Перцентили по бакетам гистограммы {source}.",
    panelBelowHttp:
      "Видна только ниже HTTP: запросы, ошибки и задержки для этой пары не считаются.",
    panelRequestsUnread:
      "Его запросы не удалось прочитать, поэтому видна ли эта пара выше HTTP, неизвестно.",
    panelSideServer: "По данным прокси сервера.",
    panelSideCaller:
      "По данным прокси вызывающей стороны: прокси сервера ничего из этого не сообщил.",
    panelSideBoth:
      "По данным прокси сервера и вызовы, которые видел только прокси вызывающей стороны: прокси сервера о них не сообщил.",
    subRequests: "{v} запр./с",
    subEvents: "{v} переслано/с",
    subErrors: "{share} ошибок",
    subDrops: "{v} отброшено/с",
    columnFrom: "Откуда",
    columnTo: "Куда",
    columnRequests: "Запросы/с",
    columnEvents: "Переслано/с",
    columnErrors: "Ошибки",
    columnBytes: "Байты/с",
    columnDrops: "Отброшено/с",
    columnSeenBy: "Видит",
    columnsUnmeasured:
      "Не показаны, их не измеряет ни один источник здесь: {columns}",
    callers: "Кто вызывает",
    callees: "Кого вызывает",
    blockCaption: "{sources} через {endpoint} · {window}",
    notObserved: "{source} это не наблюдает: ни один из {pods} не в его меше.",
    partlyObserved: "{source} наблюдает {marked} из {pods}.",
    quiet: "{source} не видит потоков к этой нагрузке или от неё за {window}.",
    quietNodeAgent:
      "{source} не видит потоков к этой нагрузке или от неё за {window}; видны только узлы, где работает его агент.",
    ofCronJob:
      "Потоки считаются для CronJob {name}, который создал этот Job: источники записывают все его запуски на него.",
    quietNotRead:
      "Видит ли {source} потоки к этой нагрузке или от неё, неизвестно: их не удалось прочитать ({said}).",
    quietUnmatched:
      "{source} называет нагрузки по их подам, а поды в пространстве имён {namespace} прочитать не удалось, поэтому потоки этой нагрузки в {source} не найдены.",
    shareWay: "Направление",
    sharePeer: "Нагрузка",
    shareNumbers: "Числа",
  },
  cost: {
    title: "Стоимость",
    perHour: "В час",
    perMonth: "В месяц",
    monthNote: "Прогноз: часовая ставка × 730 часов, а не счёт.",
    idle: "Простаивает",
    idleCluster: "Простаивает в кластере",
    idleUnpriced: "Неизвестно, пока ни у одного узла нет цены.",
    idleNote: "Оплачено и никому не отдано.",
    reservedNote:
      "Оплачено и никому не отдано; {amount} из этого держат за собой kubelet и система.",
    theCluster: "Кластер",
    unclaimed: "Тома, которые никто не занял",
    fee: "Плата за управление кластером",
    atLeast: "не меньше {amount}",
    atMost: "не больше {value}",
    ofPods: {
      one: "{value} (по замерам {read} из {n} пода)",
      few: "{value} (по замерам {read} из {n} подов)",
      many: "{value} (по замерам {read} из {n} подов)",
      other: "{value} (по замерам {read} из {n} подов)",
    },
    notKnown: "Неизвестно",
    shareNoTotal: "неизвестна: нет итога",
    shareBothFloors: "неизвестна: обе суммы оценки снизу",
    notPriced: "без цены",
    notMeasured: "не измерено",
    fromOpenCost:
      "По рядам OpenCost в Prometheus по адресу {endpoint}, в той валюте, на которую настроен OpenCost. Нагрузке засчитывается большее из того, что она запросила, и того, что потратила.",
    fromPrices:
      "Оценка по ценам, введённым для {context}: {prices}. Доля нагрузки считается по тому, что запрашивают её поды.",
    priceCpu: "{price} за vCPU в час",
    priceMemory: "{price} за ГиБ памяти в час",
    priceStorage: "{price} за ГиБ хранилища в месяц",
    priceNoStorage: "у хранилища нет цены",
    priceGpu: "{price} за GPU в час",
    byNamespace: "По пространствам имён",
    byWorkload: "По нагрузкам",
    byNode: "По узлам",
    share: "Доля",
    cpu: "CPU",
    memory: "Память",
    gpu: "GPU",
    storage: "Хранилище",
    loadBalancers: "Балансировщики",
    workload: "Нагрузка",
    cpuRequested: "Запрошено CPU",
    cpuUsed: "Потрачено CPU, {window}",
    memoryRequested: "Запрошено памяти",
    memoryUsed: "Потрачено памяти, {window}",
    usedAvgPeak: "{avg} в среднем · {peak} в пике",
    usedAvgPeakFor: "{avg} в среднем · {peak} в пике, за {age}",
    usedAvg: "{avg} в среднем",
    usedPeak: "{peak} в пике",
    usedPeakFor: "{peak} в пике, за {age}",
    efficiency: "Эффективность",
    effMeasured: "{avg} в среднем, {peak} в пике",
    effMeasuredFor: "{avg} в среднем, {peak} в пике, за {age}",
    effYoung:
      "Самый молодой её под запущен {age} назад, и цифры охватывают только это время. Не запрашивает ли она лишнего, решается по целым суткам.",
    effUndated:
      "Неизвестно, когда запущены её поды, поэтому цифры могут охватывать не целые сутки, и лишний ли запрос, не оценивается.",
    effNoSupplier: "не измерено: нужен Prometheus",
    effReading: "читаю…",
    effFailed: "не удалось прочитать потребление: {said}",
    effNoSamples: "нет замеров за {window}",
    effNoSamplesYet: "замеров ещё нет, под запущен {age} назад",
    noSamplesYet: "замеров ещё нет",
    effUnrequested: "ничего не запрошено",
    overRequested: "За сутки пик не дошёл и до половины запроса.",
    instanceType: "Тип машины",
    spot: "Spot",
    spotYes: "spot",
    spotNo: "по требованию",
    allocated: "Отдано",
    reserved: "Держит система",
    noRows: "В этой области на узлах ничего не запущено.",
    rest: {
      one: "Показаны {kept} нагрузок, которые запрашивают больше всего; ещё {n} стоит {amount} в час. Сузьте пространства имён, чтобы её увидеть.",
      few: "Показаны {kept} нагрузок, которые запрашивают больше всего; ещё {n} стоят {amount} в час вместе. Сузьте пространства имён, чтобы их увидеть.",
      many: "Показаны {kept} нагрузок, которые запрашивают больше всего; ещё {n} стоят {amount} в час вместе. Сузьте пространства имён, чтобы их увидеть.",
      other:
        "Показаны {kept} нагрузок, которые запрашивают больше всего; ещё {n} стоят {amount} в час вместе. Сузьте пространства имён, чтобы их увидеть.",
    },
    trendTitle: "Стоимость в час",
    trendCaption:
      "Точка каждые {step}; разрыв означает, что за этот промежуток в Prometheus нет замеров.",
    trendNoSupplier:
      "Подключённый Prometheus нарисует, как это менялось за 6 часов, сутки и неделю.",
    trendEmptyOpenCost: "В Prometheus нет замеров OpenCost за это окно.",
    trendEmptyEstimate:
      "В Prometheus нет kube_node_status_capacity за это окно; его пишет kube-state-metrics.",
    trendFailed: "Не удалось прочитать динамику из {endpoint}: {said}",
    trendNoSample: "нет замера",
    trendReadings: {
      one: "{n} замер, разрывов: {gaps}, пик {peak} в час",
      few: "{n} замера, разрывов: {gaps}, пик {peak} в час",
      many: "{n} замеров, разрывов: {gaps}, пик {peak} в час",
      other: "{n} замера, разрывов: {gaps}, пик {peak} в час",
    },
    nothing:
      "Узнать, во что обходится кластер, можно двумя способами. Подключите Prometheus, в котором есть ряды OpenCost, и страница прочитает их цены: {integrations}. Kubecost пишет ряды с теми же именами. Или {prices}: сколько вам стоят vCPU, ГиБ памяти и ГиБ хранилища, и страница оценит стоимость по ёмкости узлов и запросам нагрузок.",
    integrationsLink: "Интеграции › Prometheus",
    enterPrices: "введите цены",
    pricesOffer:
      "Или {prices}, и страница оценит стоимость по ёмкости узлов и запросам нагрузок.",
    noSeries:
      "Prometheus по адресу {endpoint} ответил, но рядов OpenCost (node_total_hourly_cost) в нём нет. OpenCost пишет их, когда его /metrics собирается в этот Prometheus; Kubecost пишет ряды с теми же именами.",
    noNodePrices:
      "OpenCost в Prometheus по адресу {endpoint} не дал цену ни одному узлу этого кластера: прайс-листа для них он не нашёл.",
    noNodePricesLastFailed:
      "OpenCost в Prometheus по адресу {endpoint} в последнем полученном ответе не дал цену ни одному узлу этого кластера; следующее чтение не удалось ({said}).",
    whyNoNodePrices:
      "OpenCost не нашёл прайс-листа для этих узлов, так бывает на kind или у провайдера, которого он не знает. Задайте OpenCost свои цены или {prices}, и страница посчитает по ним.",
    whySomeNodePrices:
      "OpenCost не нашёл для них прайс-листа. Задайте OpenCost свои цены для них.",
    unreachable: "Prometheus по адресу {endpoint} не ответил: {said}",
    failed:
      "Не удалось прочитать стоимость из Prometheus по адресу {endpoint}: {said}",
    lastFailed:
      "Последнее чтение из Prometheus по адресу {endpoint} не удалось ({said}); цифры взяты из предыдущего.",
    lineLastFailed:
      "{line}. Последнее чтение не удалось ({said}); это цифры предыдущего.",
    estimateMeanwhile:
      "Цифры ниже оценены по ценам, введённым для этого кластера.",
    basisQuestion: "Что в этом кластере стоит денег?",
    podsLabel: "поды",
    nodesUnpriced: {
      one: "{n} узел не сообщает ёмкость, цену не посчитать: {names}.",
      few: "{n} узла не сообщают ёмкость, цену не посчитать: {names}.",
      many: "{n} узлов не сообщают ёмкость, цену не посчитать: {names}.",
      other: "{n} узла не сообщают ёмкость, цену не посчитать: {names}.",
    },
    nodesUnpricedOpenCost: {
      one: "{n} узел без цены в OpenCost: {names}.",
      few: "{n} узла без цены в OpenCost: {names}.",
      many: "{n} узлов без цены в OpenCost: {names}.",
      other: "{n} узла без цены в OpenCost: {names}.",
    },
    foreignNodes: {
      one: "Prometheus по адресу {endpoint} оценивает ещё {n} узел, которого этот кластер не перечисляет: {names}. В итоги он не входит, но цифры по пространствам имён и хранилищу могут включать чужой кластер.",
      few: "Prometheus по адресу {endpoint} оценивает ещё {n} узла, которых этот кластер не перечисляет: {names}. В итоги они не входят, но цифры по пространствам имён и хранилищу могут включать чужой кластер.",
      many: "Prometheus по адресу {endpoint} оценивает ещё {n} узлов, которых этот кластер не перечисляет: {names}. В итоги они не входят, но цифры по пространствам имён и хранилищу могут включать чужой кластер.",
      other:
        "Prometheus по адресу {endpoint} оценивает ещё {n} узла, которых этот кластер не перечисляет: {names}. В итоги они не входят, но цифры по пространствам имён и хранилищу могут включать чужой кластер.",
    },
    jobsUnread:
      "Не удалось получить список Job ({said}): запуски CronJob показаны каждый как свой Job, а не под CronJob.",
    heldUnread:
      "Не удалось сосчитать, что занято на каждом узле ({said}), поэтому неизвестно, сколько простаивает.",
    gpusUnpriced: "У GPU на {names} нет введённой цены.",
    storageUnpriced: "У хранилища нет введённой цены: {volumes}, {size}.",
    storageUnpricedOpenCost:
      "У хранилища нет цены в этом Prometheus: {volumes}, {size}. Сбор, который оставляет только ряды node_, kube_, container_ и kubecost_, отбрасывает pv_hourly_cost.",
    volumesUnpriced: {
      one: "У {n} тома есть размер, но нет цены: {names}.",
      few: "У {n} томов есть размер, но нет цены: {names}.",
      many: "У {n} томов есть размер, но нет цены: {names}.",
      other: "У {n} тома есть размер, но нет цены: {names}.",
    },
    volumesUnsized: {
      one: "У {n} тома есть цена, но нет размера: {names}.",
      few: "У {n} томов есть цена, но нет размера: {names}.",
      many: "У {n} томов есть цена, но нет размера: {names}.",
      other: "У {n} тома есть цена, но нет размера: {names}.",
    },
    nodesUnread: "Итога по кластеру нет: список узлов не прочитан ({said}).",
    missingLabels:
      "У части рядов OpenCost нет меток, по которым страница их связывает: {labels}.",
    workloadsFailed:
      "Не удалось прочитать стоимость каждой нагрузки: {said}. Итоги верны.",
    unplaced: {
      one: "{amount} в час в {namespace} приходится на {n} под, которого кластер не показывает на узле.",
      few: "{amount} в час в {namespace} приходится на {n} пода, которых кластер не показывает на узлах.",
      many: "{amount} в час в {namespace} приходится на {n} подов, которых кластер не показывает на узлах.",
      other:
        "{amount} в час в {namespace} приходится на {n} пода, которых кластер не показывает на узлах.",
    },
    waiting: {
      one: "{n} под ждёт узла и ничего не стоит, пока его не разместят.",
      few: "{n} пода ждут узла и ничего не стоят, пока их не разместят.",
      many: "{n} подов ждут узла и ничего не стоят, пока их не разместят.",
      other: "{n} пода ждут узла и ничего не стоят, пока их не разместят.",
    },
    pricesEnter: "Ввести цены…",
    pricesEdit: "Цены…",
    pricesTitle: "Цены для {context}",
    pricesHint:
      "Сколько вам стоят ресурсы этого кластера. Страница «Стоимость» считает по ним, если ни один Prometheus не хранит ряды OpenCost. Валюта служит только подписью, её никто не пересчитывает.",
    pricesNotUsed:
      "Для этого кластера отвечают ряды OpenCost, поэтому страница показывает их цены, а не эти.",
    fieldCpu: "За vCPU в час",
    fieldMemory: "За ГиБ памяти в час",
    fieldStorage: "За ГиБ хранилища в месяц",
    fieldGpu: "За GPU в час",
    fieldCurrency: "Валюта",
    optional: "необязательно",
    pricesWrong:
      "Цена должна быть числом, нулём или больше, а для CPU и памяти она обязательна.",
    pricesForget: "Забыть эти цены",
    settingsPrices:
      "Стоимость оценивается по {cpu} за vCPU в час и {memory} за ГиБ в час.",
    settingsNoPrices: "Цены для оценки стоимости не введены.",
    linePerHour: "{amount} в час",
    linePerMonth: "{amount} в месяц по прогнозу",
    lineShare: "{share} от кластера",
    lineShareAtMost: "не больше {share} от кластера",
    lineShareAtLeast: "не меньше {share} от кластера",
    lineShareBothFloors:
      "доля от кластера неизвестна: обе суммы лишь оценки снизу",
    lineShareNoTotal: "доля от кластера неизвестна, как и его итог",
    lineFromOpenCost: "по OpenCost",
    lineFromPrices: "оценка по введённым ценам",
    lineNotPriced: "Ни один ряд OpenCost не дал цену её подам.",
    lineNothingOnANode:
      "На узлах из этого ничего не запущено, поэтому сейчас сюда ничего не начисляется.",
    lineCut:
      "Не входит в {kept} нагрузок этого пространства имён, которые запрашивают больше всего; остальные страница «Стоимость» складывает.",
    lineBilledTo: "Оплачивается как {kind} {name}: {line}",
    effBilledTo: "У {kind} {name}, по всем запускам: {line}",
    lineNotRead: "В прочитанной стоимости её пока нет.",
    lineNoSeries: "В этом Prometheus нет рядов OpenCost; подробнее на {page}.",
    lineCostPage: "странице «Стоимость»",
    lineUnread: "Не удалось прочитать, сколько это стоит.",
    lineFailed: "Не удалось прочитать, сколько это стоит: {said}",
    lineJobsUnread:
      "Неизвестно: не удалось получить список Job, которые её запускают ({said}).",
  },
  hints: {
    mostLikely: "Скорее всего",
    notTested:
      "Пометкой «Скорее всего» приложение отмечает цепочку, которую прочитало до конца, но не проверило: отсюда не отправлялось ни одного пакета.",
    googleIt: "Найти в поиске",
    copyForAgent: "Скопировать для агента",
    copiedForAgent: {
      one: "Скопирован {n} символ. Прочитайте перед тем, как вставлять: в строках лога то, что напечатал контейнер.",
      few: "Скопировано {n} символа. Прочитайте перед тем, как вставлять: в строках лога то, что напечатал контейнер.",
      many: "Скопировано {n} символов. Прочитайте перед тем, как вставлять: в строках лога то, что напечатал контейнер.",
      other:
        "Скопировано {n} символа. Прочитайте перед тем, как вставлять: в строках лога то, что напечатал контейнер.",
    },
    searchNoEngine:
      "Поисковика нет: свой URL в настройках не является адресом.",
    searchOpens: "откроется {site}; движок меняется в настройках",
    killedByLiveness:
      "{container} не завершается сам: kubelet убивает его, потому что не проходит liveness-проба, уже {restarts}. Слова kubelet: {said}",
    guessPendingClaims:
      "Скорее всего: PersistentVolumeClaim, который он монтирует, не привязан, а пока это так, планировщик узлы не рассматривает. Ёмкость узлов, скорее всего, ни при чём; что ждёт provisioner, обычно видно в событиях самого claim.",
    checkClaims: "Посмотрите его PersistentVolumeClaim: привязаны ли и к чему",
    guessCrashLoop:
      "Скорее всего: {container} сам завершается сразу после старта, уже {restarts}. Причина, скорее всего, в его последних строках перед выходом.",
    guessCrashRefusedSidecar:
      "Скорее всего: на {host}:{port} внутри этого пода никто не отвечает. Этот адрес принадлежит sidecar-контейнеру {sidecar}, который сейчас {state}; само приложение, скорее всего, в порядке и ждёт его.",
    guessCrashRefusedServiceEmpty:
      "Скорее всего: {host}:{port} отказал в соединении. Этот адрес у Service {service}, за которым сейчас нет ни одного готового эндпоинта; сам под, скорее всего, в порядке.",
    guessCrashRefusedServiceReady:
      "Скорее всего: {host}:{port} отказал в соединении. Этот адрес у Service {service}, готово {ready} из {total} эндпоинтов, так что отказ, скорее всего, идёт от процесса за ним, а не от кластера.",
    guessCrashTimeoutServiceEmpty:
      "Скорее всего: {host}:{port} так и не ответил. Этот адрес у Service {service}, за которым сейчас нет ни одного готового эндпоинта; сам под, скорее всего, в порядке.",
    guessCrashTimeoutServiceReady:
      "Скорее всего: {host}:{port} так и не ответил. Этот адрес принадлежит Service {service}, готовых эндпоинтов: {ready} из {total}, и ни одна NetworkPolicy здесь не ограничивает исходящий трафик этого пода или входящий трафик тех подов, поэтому пакеты, вероятно, теряются где-то ещё: в собственной политике сетевого плагина или потому, что на этом порту никто не слушает.",
    guessCrashTimeoutServicePolicy:
      "Скорее всего: {host}:{port} так и не ответил. Этот адрес принадлежит Service {service}, готовых эндпоинтов: {ready} из {total}, а на пути стоит NetworkPolicy: {policies}. Соединение, которое она не разрешает, отбрасывается, и выглядит это, вероятно, именно так.",
    guessCrashTimeoutServicePoliciesUnread:
      "Скорее всего: {host}:{port} так и не ответил. Этот адрес принадлежит Service {service}, готовых эндпоинтов: {ready} из {total}, так что пакеты, вероятно, теряются по дороге. Обычно причина в NetworkPolicy, но политики на этом пути прочитать не удалось, поэтому приложение не может сказать точно.",
    guessCrashServiceUncounted:
      "Скорее всего: приложение не может достучаться до {host}:{port}. Этот адрес у Service {service}, а что стоит за ним, прочитать не удалось. Готов ли там кто-нибудь, вероятно, стоит проверить первым делом, но отсюда этого не сказать.",
    guessCrashInClusterUnread:
      "Скорее всего: приложение не может достучаться до {host}:{port}, адреса внутри кластера. Объекты Service этого пространства имён прочитать не удалось, поэтому кто отвечает на этот адрес, отсюда не видно; это стоит проверить вручную.",
    guessCrashLoopback:
      "Скорее всего: {host}:{port} отказал в соединении, а этот адрес принадлежит самому поду. Обычно это sidecar-контейнер, который не поднялся или не слушает этот порт. Ни один контейнер этого пода его не объявляет.",
    guessCrashUnreachableOutside:
      "Скорее всего: до {host}:{port} не достучаться, и строка не говорит, ответил ли кто-нибудь. Обычно дело в маршруте или имени, которое из этого кластера ведёт в никуда. Приложение видит дорогу, но не то, что в её конце.",
    guessCrashInClusterUnknown:
      "Скорее всего: приложение не может достучаться до {host}:{port}, адреса внутри кластера, на который не отвечает ни один Service в этом пространстве имён. Вероятно, адрес неверный или Service находится в другом пространстве имён.",
    guessCrashTimeoutOutside:
      "Скорее всего: {host} снаружи кластера, и пакеты теряются по дороге, обычно из-за egress-политики, файрвола или allow-list без адреса этого кластера. Приложение видит только дорогу, не то, что в её конце.",
    guessCrashRefusedOutside:
      "Скорее всего: {host}:{port} ответил и отказал. Что-то снаружи кластера отклонило соединение, обычно сам сервис или прокси перед ним; файрвол дал бы таймаут.",
    guessOom:
      "Скорее всего: {container} убивают за память сверх лимита. Скорее всего, ему нужен лимит выше, или в нём утечка.",
    guessOomWithLimit:
      "Скорее всего: {container} убивают за память сверх лимита {limit}. Вероятно, ему нужен лимит выше, или в нём утечка.",
    guessOomUnsaid:
      "Скорее всего: {container} убивают за то, что он превышает лимит памяти {limit}. Он завершается с кодом 137, то есть его убили; kubelet пишет Error, а не OOMKilled, когда ядро убивает не главный процесс контейнера, а запущенный им.",
    guessImagePull:
      "Скорее всего: образ {image} не скачивается, обычно неверный тег, приватный registry без pull secret или registry с лимитом запросов.",
    guessFailedMount:
      "Скорее всего: том{volume} не монтируется, уже {attempts}, обычно Secret или ConfigMap, которых ещё нет, или несвязанный PersistentVolumeClaim.",
    guessPendingSame:
      "Скорее всего: ни один узел не подходит. Планировщик дал один и тот же ответ {times}, так что с узлами, вероятно, ничего не менялось с первого вопроса.",
    guessPendingVaried:
      "Скорее всего: ни один узел не подходит, а ответ планировщика менялся за {attempts}, так что узлы, вероятно, меняются у него на глазах.",
    guessPendingTopologyLabel:
      "Скорее всего: ни у одного узла нет метки, по которой его ограничение topology spread распределяет поды, поэтому планировщик не сможет его разместить, пока такая метка не появится.",
    guessPendingTopologyKey:
      "Скорее всего: на узлах нет метки {key}, по которой его ограничение topology spread распределяет поды: она есть на {carrying} из {nodes}. Планировщик, вероятно, не сможет разместить его на узле без неё.",
    guessPendingTopologyKeyUncounted:
      "Скорее всего: на узлах нет метки {key}, по которой его ограничение topology spread распределяет поды, поэтому планировщик не сможет его разместить, пока она не появится. Узлы прочитать не удалось, поэтому на скольких из них она есть, здесь не посчитано.",
    guessPendingTopology:
      "Скорее всего: на любом узле нарушится его ограничение topology spread, поэтому он ждёт, пока не изменятся его поды или узлы.",
    notPlacedYet:
      "Ещё не размещён: планировщик пока не нашёл для него узел, но под ещё в пределах ожидания, которое даётся новому поду, так что это пока не сбой.",
    guessUnknownUnread:
      "События пода прочитать не удалось, поэтому отсюда не сказать, что скорее всего не так. Приложение смогло посмотреть только на состояния контейнеров ниже.",
    guessProbeUnnamed:
      "Скорее всего: проверка не проходит, и kubelet на это реагирует, уже {times}; событие не говорит, какая именно. Вероятно, приложение стартует медленнее, чем позволяет проверка, или слушает другой порт или путь.",
    guessProbe:
      "Скорее всего: проверка {probe} не проходит, и kubelet на это реагирует, уже {times}. Вероятно, приложение стартует медленнее, чем позволяет проверка, или слушает другой порт или путь.",
    factLastLineSaid: "Последняя строка перед выходом: {line}",
    factEgressRestricted:
      "Исходящий трафик этого пода ограничивает NetworkPolicy: {policies}. Выходит только то, что она разрешает.",
    factEgressOpen:
      "Ни одна NetworkPolicy в {namespace} не ограничивает исходящий трафик этого пода.",
    factIngressRestricted:
      "Входящий трафик подов за {service} ограничивает NetworkPolicy: {policies}. Входит только то, что она разрешает.",
    factIngressOpen:
      "Ни одна NetworkPolicy не ограничивает входящий трафик подов за {service}.",
    factPoliciesUnread:
      "NetworkPolicy пространства имён {namespace} прочитать не удалось, поэтому сказать, отбрасывает ли одна из них это соединение, нельзя.",
    factExited: "{container} завершился с кодом {code}, уже {restarts}.",
    factRestarts: "{container} перезапускался {times}.",
    countRestarts: {
      one: "{n} перезапуск",
      few: "{n} перезапуска",
      many: "{n} перезапусков",
      other: "{n} перезапуска",
    },
    countAttempts: {
      one: "{n} попытка",
      few: "{n} попытки",
      many: "{n} попыток",
      other: "{n} попытки",
    },
    countTimes: {
      one: "{n} раз",
      few: "{n} раза",
      many: "{n} раз",
      other: "{n} раза",
    },
    factKubeletSaid: "Kubelet сказал: {message}",
    factSchedulerSaid: "Планировщик сказал: {message}",
    checkLastLinesUnnamed:
      "Посмотрите последние строки перед выходом; событие не говорит, какого контейнера",
    stateWaiting: "ждёт",
    stateWaitingReason: "{reason}",
    stateExited: "вышел с кодом {code}",
    stateRunning: "работает",
    stateRunningNotReady: "работает, не готов",
    checkLastLines: "Прочитать последние строки {container} перед выходом",
    checkSidecarLines: "Прочитать последние строки {sidecar}",
    checkNetworkPolicy: "Прочитать NetworkPolicy {name}: что она пропускает",
    checkService: "Проверить Service {service}: эндпоинты и что за ними",
    checkConfig:
      "Посмотреть {kind} {name}, если адрес неверный, а не недоступный",
    checkLimits: "Сравнить лимит памяти с тем, сколько контейнер потребляет",
    checkNode: "Посмотреть узел {node}: давление памяти и что ещё там работает",
    checkImageRef:
      "Проверить ссылку на образ {image}: тег, registry, pull secret",
    checkMountedSecret:
      "Secret {name}: его монтирует под. Pull-секрет задаётся в другом поле, а его приложение не читает",
    checkPullSecret: "Secret {name}: pull secret, который монтирует под",
    checkVolumeRef: "{kind} {name}: существует ли, связан ли",
    checkRequests: "Сравнить requests с тем, сколько свободно на узлах",
    checkNodes: "Посмотреть узлы: taints, ёмкость, что уже размещено",
    checkTopologyLabels:
      "Проверьте метки узлов: есть ли на них ключ, по которому распределяет ограничение topology spread",
    checkTopologyKey:
      "Проверьте метку {key} на узлах: она есть на {carrying} из {nodes}",
    checkTopologyKeyUncounted: "Проверьте, есть ли на узлах метка {key}",
    checkTopologySpread:
      "Сравните ограничение topology spread с тем, где уже работают его поды",
    checkTaints: "Сравните taints узлов с tolerations пода",
    checkNodeSelector: "Сравните nodeSelector и affinity пода с метками узлов",
    checkProbe:
      "Прочитать пробу: порт, путь, начальная задержка, против того, что слушает контейнер",
    notReadService: "Service в {namespace} ({reason})",
    notReadEndpoints: "эндпоинты Service {service} ({reason})",
    notReadLogs: "последние строки {container} ({reason})",
    noLikelyCauseEventsUnread:
      "События не удалось прочитать, поэтому вероятная причина не предлагается.",
    notReadEvents: "события этого пода ({reason})",
    eventsHeld:
      "Список стоит на месте, пока здесь указатель, чтобы строка не сдвинулась из-под него",
    notReadOtherNamespace:
      "объекты Service в {namespace}, где находится этот адрес: приложение прочитало только пространство имён самого пода",
    notReadPolicies: "NetworkPolicy пространства имён {namespace} ({reason})",
    notReadPods: "поды пространства имён {namespace} ({reason})",
    notReadPodSpec: "спецификация этого пода ({reason})",
    notReadNodes: "узлы ({reason})",
  },
  services: {
    myServices: "Мои сервисы",
    pin: "Закрепить",
    unpin: "Открепить",
    unpinned: "Откреплено: {name}",
    noneYetHint:
      "Закрепите Deployment, StatefulSet, DaemonSet или CronJob на его странице, и здесь будут видны его готовность и последнее изменение. В этом кластере пока ничего не закреплено.",
    pickOneToPin: "Выбрать, что закрепить",
    readyOf: "{ready}/{total} готовы",
    gone: "не существует",
    reading: "читаем…",
    couldNotRead: "не удалось прочитать",
    wayIn: "Вход",
    notReadYet: "ещё не прочитано",
    nothingPublishes: "ничто его не публикует",
    nothingBehind: "за ним ничего нет",
    everyWayShut: "все входы закрыты NetworkPolicy",
    noWayServes: "ни один вход не обслуживается",
    someWaysDown: {
      one: "{n} из {of} входов не обслуживается",
      few: "{n} из {of} входов не обслуживаются",
      many: "{n} из {of} входов не обслуживаются",
      other: "{n} из {of} входов не обслуживаются",
    },
    noControllerServes: "его класс никто не обслуживает",
    noAddressPublished: "адрес не опубликован",
    moreWays: "ещё {n}",
    lastChange: "Последнее изменение",
    lastChangeUnsettled:
      "неизвестно: записи под этим именем могут быть от другого кластера",
    lastChangeUnchecked:
      "неизвестно: записи под этим именем могут быть от другого кластера ({reason})",
    lastChangeUnplaced:
      "{change}; записано, когда проверить, какой это кластер, не удалось, поэтому может быть от другого кластера",
    nothingSeen: "приложение ничего не видело, пока смотрело",
    nothingSeenSinceLetGo:
      "приложение ничего не видело с {at}: более старые изменения удалены",
    nothingSeenSinceCleared:
      "приложение ничего не видело с {at}, когда историю очистили",
    waitingOn: "Ждём",
    notLookedAt: "Не смотрели",
    pinsFull: {
      one: "В этом кластере уже закреплён {n} сервис",
      few: "В этом кластере уже закреплено {n} сервиса",
      many: "В этом кластере уже закреплено {n} сервисов",
      other: "В этом кластере уже закреплено {n} сервиса",
    },
    pinsFullHint:
      "Открепите что-нибудь на домашней странице, чтобы освободить место.",
    pinWords:
      "pin закрепить мои сервисы домашняя страница избранное favourite my services home page",
    notifyOn: "Сообщать, если сервис сломается",
    notifyOff: "Не сообщать о сервисе",
    notifyUnsupported: "Уведомления для CronJob недоступны.",
    breakNotificationTitle: "{name} сломался в кластере {context}",
    breakNotificationBody: "{reason}",
    breakReasonGone: "Рабочей нагрузки больше нет.",
    breakReasonReplicas: {
      one: "Готово только {ready} из {total} реплики.",
      few: "Готово только {ready} из {total} реплик.",
      many: "Готово только {ready} из {total} реплик.",
      other: "Готово только {ready} из {total} реплик.",
    },
  },
  share: {
    publish: "Опубликовать",
    publishTo: "Опубликовать на {target}",
    published: "Опубликовано, версия {n}",
    publishing: "Публикую…",
    publishFailed: "Не удалось опубликовать",
    copyLink: "Скопировать ссылку",
    saveInstead: "Вместо этого сохранить как HTML",
    target: "Куда",
    noTargets:
      "Мест публикации пока нет. Отчёт сохраняется файлом, пока вы не добавите место в «Настройки › Публикация».",
    targetNoKey:
      "У этого места публикации ещё нет ключа; добавьте его в «Настройки › Публикация».",
    publicWarning:
      "Прочитать сможет любой, у кого есть ссылка, и сам {host}. В отчёте имена вашего кластера, образы и строки логов.",
    publicAcknowledge: "Я понимаю, что уходит с этой машины",
    addTarget: "Добавить место",
    targetLabel: "Название",
    targetUrl: "Адрес API",
    targetKind: "Тип",
    targetKindPostplan: "postplan",
    targetKindGeneric: "Обычный endpoint",
    targetPublic: "Прочитать сможет любой со ссылкой",
    targetPublicHint:
      "Включите для сервиса, открытого в интернет. Такое место рисуется зарезервированным красным, и публикация туда каждый раз просит подтверждения.",
    targetKey: "Ключ API",
    targetKeyKept: "Ключ сохранён. Оставьте пустым, чтобы не менять.",
    importPostplan: "Импортировать ключ, который уже есть у postplan",
    importedPostplan:
      "Будет использован ключ из ~/.postplan, он оканчивается на {key}",
    importFailed: "Не удалось прочитать ключ из ~/.postplan",
    saveTargetFailed: "Не удалось сохранить место публикации",
    removeTargetFailed: "Не удалось удалить место публикации",
    noPostplanKey: "Ключа postplan на этой машине нет.",
    verify: "Проверить ключ",
    verified: "{account} · ключ {key}",
    verifyFailed: "Место публикации не приняло ключ",
    removeTarget: "Удалить",
    removeTargetTitle: "Убрать место публикации {name}?",
    removeTargetBody: "Оно больше не будет предлагаться при отправке отчёта.",
    targetsEmpty: "Мест публикации пока нет. Отчёты сохраняются файлами.",
    share: "Поделиться",
    shareThis: "Поделиться этой страницей",
    captured: "Снято",
    openInRubick: "Открыть в Rubick",
    linkFallback: "или вставьте ссылку в поиск Rubick:",
    sectionVerdict: "Скорее всего",
    sectionTraffic: "Как до него доходит трафик",
    sectionConnections: "С чем он связан",
    sectionChanges: "Что изменилось",
    sectionLogs: "Строки лога",
    sectionNotRead: "Не прочитано",
    publishedNoLink: "Адресат не сказал, куда положил.",
    targetsUnread: "Не удалось прочитать список мест публикации.",
    targetsReading: "Читаем список адресатов…",
    chainStillReading:
      "На момент снимка приложение ещё не дочитало, что с этим связано.",
    nothingHere: "Здесь пусто.",
    previousRun: "предыдущий запуск",
    kicker: "Расследование",
    kickerScreen: "Снимок экрана",
    created: "Создан",
    stillReading: "На момент отчёта ещё читалось.",
    rowsNotWhole: "В этих строках не всё, что запрашивалось.",
    listDelivery: "Только строки, у которых доставка: {filter}.",
    onlyGroup: "Только группа «{group}».",
    changesWindow: "Что изменилось за последние {window}.",
    staleRead:
      "На момент отчёта прочитать {label} не удалось: в файле показано то, что получено в {time}, при последнем успешном чтении.",
    shareScreen: "Поделиться этим экраном",
    rowsMore: {
      one: "Ещё {n} строка есть в приложении.",
      few: "Ещё {n} строки есть в приложении.",
      many: "Ещё {n} строк есть в приложении.",
      other: "Ещё {n} строки есть в приложении.",
    },
    atCapture: "на момент снимка",
    initContainer: "init",
    kindNotLookedAt: "{kind}: не смотрели, когда читали связи",
    notReadCount: {
      one: "{n} вещь прочитать не удалось. Список в конце.",
      few: "{n} вещи прочитать не удалось. Список в конце.",
      many: "{n} вещей прочитать не удалось. Список в конце.",
      other: "{n} вещи прочитать не удалось. Список в конце.",
    },
    allRead: "Всё, что названо в отчёте, прочитано.",
    includeLogs: "Добавить строки лога",
    logsShown: {
      one: "{n} строка, как её показывала вкладка Logs",
      few: "{n} строки, как их показывала вкладка Logs",
      many: "{n} строк, как их показывала вкладка Logs",
      other: "{n} строки, как их показывала вкладка Logs",
    },
    logsTail: {
      one: "последние {shown} из {n} строки, что показывала вкладка Logs",
      few: "последние {shown} из {n} строк, что показывала вкладка Logs",
      many: "последние {shown} из {n} строк, что показывала вкладка Logs",
      other: "последние {shown} из {n} строки, что показывала вкладка Logs",
    },
    logsFromHint: "строки, которые прочитала «Скорее всего» для вердикта",
    logsNotOpened:
      "Нет: вкладка Logs не была открыта на этой странице, когда делался отчёт.",
    logsLeftOut:
      "Тот, кто поделился отчётом, не стал добавлять в него строки лога.",
    logsOffInSettings:
      "У того, кто поделился отчётом, строки лога выключены для всего, что приложение отдаёт наружу.",
    openLink: "Открыть {url}",
    journalEmpty:
      "Приложение не следило за этим кластером, поэтому изменений не записало.",
    madeBy: "Сделано в Rubick",
    noSecrets: "Значения секретов в этот файл не попадают никогда.",
    screenGaveNothing:
      "С этого экрана в файл ничего не попало: откройте его в Rubick, чтобы увидеть.",
    tableSearched:
      "Только строки, подходящие под «{query}»: список был отфильтрован.",
    columnsLeftOut: "В файл не вошло: {names}.",
    checkedNoneWrong: {
      one: "Проверен {n} объект, проблем нет.",
      few: "Проверено {n} объекта, проблем нет.",
      many: "Проверено {n} объектов, проблем нет.",
      other: "Проверено {n} объекта, проблем нет.",
    },
    traefikRouters: "Все роутеры",
    utilisationWindow: "Пик и среднее за последние {range}.",
    noSecretsLogs:
      "Значения секретов приложение в этот файл не читает. Строки лога такие, как их написал контейнер: узнаваемые пароли и токены вырезаны, но полной эта чистка быть не может.",
    saveHtml: "Сохранить как HTML",
    saved: "Сохранено в {path}",
    saveFailed: "Не удалось записать файл",
    preview: "Что попадёт в файл",
    whatItCarries:
      "Один HTML-файл с тем, что показывает эта страница: статус, данные, на которых он основан, и то, что прочитать не удалось. Выглядит так же, как в Rubick. Скриптов в нём нет, при открытии он ничего не запрашивает.",
    charactersLong: {
      one: "{n} символ",
      few: "{n} символа",
      many: "{n} символов",
      other: "{n} символа",
    },
    nothingToShare: "Пока нечего положить в отчёт.",
    trfSectionRoutes: "Маршруты",
    wlAvailable: "Доступно",
    wlParallelism: "Параллелизм",
    wlFailed: "Неудачные",
    wlUpToDate: "Актуально",
    notWrittenYet: "ещё не записано",
    textHidden: "текст скрыт",
    cmNotAfter: "Истекает",
    cmIssuer: "Издатель",
    cmDnsNames: "DNS-имена",
    cmSecret: "Secret",
    cmIssuerType: "Тип",
    cmIssuerTypeUnknown: "не один из известных типов издателя",
    cmChallengeType: "Тип challenge",
    argoDestination: "Назначение",
    argoSource: "Источник",
    argoGeneratedBy: "Сгенерировано",
    argoResources: "Ресурсы",
    argoSync: "Синхронизация",
    argoHealth: "Здоровье",
    clKubernetesVersion: "Версия Kubernetes",
    clSectionPodsOnNode: "Поды на этом узле",
    clPodsNotOpened:
      "Вкладка «Поды» не была открыта на этой странице на момент создания отчёта.",
    clPodsReadEarlier:
      "Прочитано, пока была открыта вкладка «Поды», последний раз в {time}; с тех пор не обновлялось.",
    clSectionKeys: "Ключи",
    clKeyColumn: "Ключ",
    clSizeColumn: "Размер",
    clEffectColumn: "Эффект",
    clDataUnread: "Не удалось прочитать данные: {reason}",
    netListenerConditions: "Условия слушателей",
    netPolicyTypes: "Типы политики",
    fluxSource: "Источник",
    fluxApplied: "Применено",
    fluxInterval: "Интервал",
    fluxMessage: "Сообщение",
    fluxRef: "Отслеживает",
    fluxArtifact: "Артефакт",
    scrNotReadable: "Прочитать не удалось",
    promSelector: "Селектор",
    promNamespaces: "Пространства имён",
    promEndpoints: "Эндпоинты",
    promPath: "Путь",
    promVersion: "Версия",
    promRetention: "Хранение",
    promServiceMonitorSelector: "Селектор ServiceMonitor",
    promPodMonitorSelector: "Селектор PodMonitor",
    promGroup: "Группа",
    promRule: "Правило",
    promExpr: "Выражение",
    istioGateways: "Gateway",
    istioEveryRequest: "любой запрос",
    istioProtocol: "Протокол",
    istioDestination: "Назначение",
    istioSectionRoutes: "Маршруты",
    istioSubsets: "Подмножества",
    istioModeUnset: "не задан, наследуется от mesh по умолчанию",
    istioMtlsMode: "Режим mTLS",
    istioAction: "Действие",
    istioRuleCount: "Правила",
    scrFilters: "Фильтры",
    cnpgPrimary: "Основной",
    cnpgVersion: "Версия PostgreSQL",
    cnpgArchiving: "Непрерывное архивирование",
    cnpgInstances: "Инстансы",
    cnpgRole: "Роль",
    cnpgMethod: "Метод",
    cnpgLastScheduled: "Последний запуск по расписанию",
    cnpgCluster: "Кластер",
    cnpgPoolMode: "Режим пула",
    scrWatched: "Слежение",
    scrGapsInWindow: {
      one: "{n} промежуток в этом окне не отслеживался.",
      few: "{n} промежутка в этом окне не отслеживались.",
      many: "{n} промежутков в этом окне не отслеживались.",
      other: "{n} промежутка в этом окне не отслеживались.",
    },
    scyllaMembers: "Члены",
    scyllaVersion: "Версия",
    scyllaDatacenter: "Датацентр",
    scyllaUpgrade: "Обновление",
    scyllaRacks: "Стойки",
    scyllaNodes: "Настроенные узлы",
    intConnectionAuth: "Аутентификация",
    intConnectionReachable: "Доступность",
    intAuthBasicInUrl: "basic, в адресе",
    intAuthNone: "без аутентификации",
    ciliumEveryEndpoint: "любой эндпоинт в области действия",
    ciliumExpressions: {
      one: "сужено {n} выражением, которое этот отчёт не может расписать",
      few: "сужено {n} выражениями, которые этот отчёт не может расписать",
      many: "сужено {n} выражениями, которые этот отчёт не может расписать",
      other: "сужено {n} выражения, которые этот отчёт не может расписать",
    },
    ciliumNodes: "узлы, а не эндпоинты подов",
    ciliumSpecNotHere:
      "не в том виде, который читает этот отчёт, записано как список specs:",
    ciliumAccepted: "принята",
    ciliumRejected: "отклонена",
    ciliumSelects: "Выбирает",
    ciliumRules: "Правила",
    ciliumIngressEgress: "{ingress} ingress, {egress} egress",
    ciliumDenies: "Deny-правила",
    ciliumLeavesCluster: "Выходит за пределы кластера",
    gceHealthCheck: "Проверка здоровья",
    gceApplies: "Применяет",
    gceDomains: "Домены",
    awsNoFailure: "контроллер ничего не отметил",
    awsTargetGroup: "Target group",
    awsTargets: "Targets",
    scrBasis: "Основа",
    scrSilent: "Нет рядов",
    azureType: "Тип",
    azureResource: "Ресурс Azure",
    azureBindsIdentity: "Identity",
    azureToPods: "Подам с меткой",
    azureLeavesAlone: "Не трогает",
    azureDangling: "Привязки к несуществующей identity",
  },
  files: {
    noContainers: "У этого пода не объявлено контейнеров.",
    viaDebug:
      "Просмотр через debug-контейнер {debug}, по пути {root} контейнера {container}. Режим и владелец такие, какими их видит debug-контейнер; файл, который процесс приложения прочитать не может, здесь всё же может быть виден. Debug-контейнер остаётся в поде.",
    stopVia: "Снова читать контейнер напрямую",
    viaShowsNoContainer:
      "Через {debug} не прочитать файлы ни одного контейнера",
    viaShowsNoContainerWhy:
      "Его процесс 1 не принадлежит контейнеру этого пода: контейнеры пода делят одно пространство процессов, либо debug-контейнер не направлен ни на один из них. Он остаётся в поде.",
    restartedSince:
      "Контейнер {container} перезапускался после этого листинга (перезапуск {restarts}). Всё, что было записано вне монтирований, ушло вместе с ним.",
    restartedUnlisted:
      "Контейнер {container} перезапустился (перезапуск {restarts}) раньше, чем здесь успели прочитать хоть что-то из него.",
    readNewContainer: "Прочитать новый контейнер",
    filterNamesReading: "фильтр по именам…",
    shownOf: "показано {shown} из {n}",
    noNameMatches: "Ни одно имя здесь не содержит «{filter}».",
    noNameMatchesYet:
      "Ни одно из прочитанных пока имён не содержит «{filter}».",
    clearFilter: "Очистить фильтр",
    filterNames: {
      one: "фильтр по {n} имени…",
      few: "фильтр по {n} именам…",
      many: "фильтр по {n} именам…",
      other: "фильтр по {n} именам…",
    },
    notRunning:
      "Контейнер {container} в состоянии {state}: exec делать некуда.",
    listingOf: "Файлы в {path}",
    findingWorkingDir: "Узнаём рабочий каталог {container}…",
    execRefused:
      "Этой учётной записи нельзя выполнять exec в {container}, поэтому его файлы не получить.",
    listFailedNoCode: "Список не удалось дочитать",
    previewNotRead: "Не удалось прочитать {name}, поэтому предпросмотра нет.",
    workingDirPlace: "Рабочий каталог {container}",
    mode: "Режим",
    size: "Размер",
    modified: "Изменён",
    stoppedBeforeAnything:
      "Вы остановили чтение до того, как что-то пришло, поэтому неизвестно, что здесь лежит.",
    cappedAt: {
      one: "· остановлено на {n} строке, это не весь каталог",
      few: "· остановлено на {n} строках, это не весь каталог",
      many: "· остановлено на {n} строках, это не весь каталог",
      other: "· остановлено на {n} строках, это не весь каталог",
    },
    unreadableLines: {
      one: "· {n} строку прочитать не удалось, строки не хватает",
      few: "· {n} строки прочитать не удалось, строк не хватает",
      many: "· {n} строк прочитать не удалось, строк не хватает",
      other: "· {n} строк прочитать не удалось, строк не хватает",
    },
    lostOnTheWay: {
      one: "· {n} строка потерялась по дороге, это не весь каталог",
      few: "· {n} строки потерялись по дороге, это не весь каталог",
      many: "· {n} строк потерялись по дороге, это не весь каталог",
      other: "· {n} строк потерялись по дороге, это не весь каталог",
    },
    nothingArrived: {
      one: "Инструмент перечислил {n} строку, и она потерялась по дороге, поэтому неизвестно, что здесь лежит.",
      few: "Инструмент перечислил {n} строки, и ни одна не дошла, поэтому неизвестно, что здесь лежит.",
      many: "Инструмент перечислил {n} строк, и ни одна не дошла, поэтому неизвестно, что здесь лежит.",
      other:
        "Инструмент перечислил {n} строк, и ни одна не дошла, поэтому неизвестно, что здесь лежит.",
    },
    cannotSwitchViaDebug:
      "Пока чтение идёт через debug-контейнер, строки приходят из того контейнера, на который он нацелен. Остановите его, чтобы выбрать другой.",
    emptyDirectory: "{path} пуст: инструмент отработал и ничего там не нашёл.",
    nothingReadable: {
      one: "Инструмент напечатал {n} строку, и её не удалось разобрать, поэтому неизвестно, что здесь лежит.",
      few: "Инструмент напечатал {n} строки, и ни одну не удалось разобрать, поэтому неизвестно, что здесь лежит.",
      many: "Инструмент напечатал {n} строк, и ни одну не удалось разобрать, поэтому неизвестно, что здесь лежит.",
      other:
        "Инструмент напечатал {n} строк, и ни одну не удалось разобрать, поэтому неизвестно, что здесь лежит.",
    },
    keys: "↑↓ перемещение · ↵ открыть · ⌫ вверх · {download} скачать · метки берутся из монтирований пода, те же факты показывает вкладка «Связи»",
    readingSoFar: {
      one: "читаем · пока {n} запись · {seconds} с",
      few: "читаем · пока {n} записи · {seconds} с",
      many: "читаем · пока {n} записей · {seconds} с",
      other: "читаем · пока {n} записи · {seconds} с",
    },
    readingSoFarUntimed: {
      one: "читаем · пока {n} запись",
      few: "читаем · пока {n} записи",
      many: "читаем · пока {n} записей",
      other: "читаем · пока {n} записи",
    },
    readVia: {
      one: "прочитано через {how} · {n} запись · {seconds} с",
      few: "прочитано через {how} · {n} записи · {seconds} с",
      many: "прочитано через {how} · {n} записей · {seconds} с",
      other: "прочитано через {how} · {n} записей · {seconds} с",
    },
    stoppedUntimed: {
      one: "остановлено · пришла {n} запись, это не весь каталог",
      few: "остановлено · пришло {n} записи, это не весь каталог",
      many: "остановлено · пришло {n} записей, это не весь каталог",
      other: "остановлено · пришло {n} записей, это не весь каталог",
    },
    stoppedAfter: {
      one: "остановлено · за {seconds} с пришла {n} запись, это не весь каталог",
      few: "остановлено · за {seconds} с пришло {n} записи, это не весь каталог",
      many: "остановлено · за {seconds} с пришло {n} записей, это не весь каталог",
      other:
        "остановлено · за {seconds} с пришло {n} записей, это не весь каталог",
    },
    gnuFind: "find (GNU)",
    busyboxStat: "sh + stat (busybox)",
    fromMount: "из {name}",
    noToolsTitle: "В образе нечем перечислить файлы",
    noToolsBody:
      "{tried} были выполнены напрямую в контейнере {container}, и ни одного нет. Образ {image}: файлы на месте, а инструментов их прочитать нет.",
    openViaDebug: "Открыть через debug-контейнер",
    readMountsInstead: "Показать монтирования пода вместо этого",
    debugExplained:
      "Debug-контейнер добавляет в под эфемерный контейнер с общим пространством процессов и читает файлы по /proc/1/root. Это изменение пода, оно остаётся до замены пода, и листинг об этом скажет.",
    refused: "Кластер отказал в exec в этот под",
    notRunningNow: "Контейнер {container} не запущен, exec делать некуда",
    listFailed: "Чтение каталога не завершилось: {code}",
    listingUnheard:
      "Окно не успевало за событиями, пока это читалось, и могло пропустить, чем чтение кончилось, поэтому оно остановлено.",
    unopenable:
      "{path} не удалось открыть: это не каталог, либо этому контейнеру не разрешено его читать. У debug-контейнера обычно есть права.",

    mountsOnlyIntro:
      "Что под объявляет смонтированным в {container}. Это spec, а не чтение файловой системы.",
    noMounts: "В этот контейнер ничего не смонтировано.",
    binary: "бинарный",
    text: "текст",
    lineCount: {
      one: "{n} строка",
      few: "{n} строки",
      many: "{n} строк",
      other: "{n} строки",
    },
    lineCountAtLeast: {
      one: "прочитана {n} строка, дальше есть ещё",
      few: "прочитано {n} строки, дальше есть ещё",
      many: "прочитано {n} строк, дальше есть ещё",
      other: "прочитано {n} строк, дальше есть ещё",
    },
    mountedFrom: "смонтирован из {kind} {name}",
    mountedFromSource: "смонтирован из источника {source} тома {volume}",
    mountedFromSeveral: {
      one: "смонтирован из тома {name}, в него проецируется {n} источник",
      few: "смонтирован из тома {name}, в него проецируются {n} источника; под не говорит, из какого именно этот файл",
      many: "смонтирован из тома {name}, в него проецируется {n} источников; под не говорит, из какого именно этот файл",
      other:
        "смонтирован из тома {name}, в него проецируется {n} источников; под не говорит, из какого именно этот файл",
    },
    pathCopied: "Путь скопирован",
    copyPath: "Копировать путь",
    tooBigToDownload: "Скачивание больше {cap} в этой версии отклоняется",
    bigDownloadTitle: "Скачать {name} ({size})?",
    bigDownloadBody:
      "Файл идёт через exec-канал, а он медленный: файл такого размера качается минутами, а после 30 секунд тишины скачивание прекращается. В ваш файл ничего не пишется, пока не придёт всё целиком.",
    noHeadInImage: "В образе нет head, чтобы прочитать файл.",
    readFailed: "Не удалось прочитать файл (exit {code}):",
    noPreviewBinary:
      "Для бинарного файла превью нет. Скачайте его и посмотрите в другом месте.",
    nonTextShare: "В первых 4 KiB {percent}% не текстовых байтов.",
    previewTruncated:
      "Превью обрывается на {cap}; файл продолжается. Скачайте его целиком.",
    previewRepaired:
      "Эти байты не являются корректным UTF-8. Ниже починенный текст: каждый нечитаемый байт заменён на �. Это не сам файл; чтобы получить байты, скачайте его.",
    previewWithheld:
      "Не показано: в файле закрытый ключ, а такие ключи приложение никогда не показывает. «Скачать» сохранит файл на диск как есть.",
    otherDownload: "Дождитесь завершения текущего скачивания.",
    downloaded: "Скачан {name}",
    downloadFailed: "Не удалось скачать {name}",
    noCatInImage: "В образе нет cat, чтобы скопировать файл.",
  },
  operators: {
    cnpgPageDescription:
      "Сначала сам оператор, потом каждый Cluster словами CloudNativePG, первым тот, которому вы нужны. Бэкапы берутся из объектов Backup, потому что поля статуса устарели и с плагинами пусты.",
    cnpgOperatorExplained:
      "CloudNativePG запускает один Deployment, cnpg-controller-manager, который согласует каждый Cluster в каждом пространстве имён. Версия читается из его образа, а CRD найдены при обнаружении.",
    couldNotReadClusters: "Не удалось прочитать объекты Cluster",
    clustersTab: "Кластеры",
    backupsTab: "Бэкапы",
    poolersTab: "Пулеры",
    operatorTab: "Оператор",
    clustersNeedAttention: {
      one: "{n} кластер требует внимания",
      few: "{n} кластера требуют внимания",
      many: "{n} кластеров требуют внимания",
      other: "{n} кластера требуют внимания",
    },
    noClusters:
      "Объектов Cluster нет ни в одном пространстве имён. Оператор установлен, но базу у него ещё никто не запросил.",
    controllerFact: "Контроллер",
    controllerNotFound:
      "ни у одного Deployment нет метки app.kubernetes.io/name=cloudnative-pg; CRD есть, а оператора может и не быть",
    inNamespace: "в {namespace}",
    versionUnknown: "неизвестна: нет образа контроллера, откуда её прочитать",
    fromImage: "из образа Deployment",
    canActFact: "Можно действовать",
    canPatchClusters: "patch clusters",
    canCreateBackups: "create backups",
    allowed: "да",
    allowedOnSome: "для некоторых (в строках видно, для каких)",
    refused: "отказано",
    couldNotTell: "не удалось узнать",
    checkedAgo: "проверено для вас {ago} назад",
    phaseUnknown: "фаза не записана",
    primaryFact: "Primary",
    readyFact: "Готовы",
    readyOfDeclared: {
      one: "{ready} из {n} инстанса",
      few: "{ready} из {n} инстансов",
      many: "{ready} из {n} инстансов",
      other: "{ready} из {n} инстансов",
    },
    readyMembersOfDeclared: {
      one: "{ready} из {n} участника",
      few: "{ready} из {n} участников",
      many: "{ready} из {n} участников",
      other: "{ready} из {n} участников",
    },
    readyConditionFalse: "условие Ready False",
    archivingFact: "Архивация WAL",
    archivingNotDeclared: "не объявлена",
    backupsFact: "Бэкапы",
    backupsUnknown:
      "неизвестно: объекты Backup прочитать не удалось, поэтому о них ничего не сказано",
    backupsNone: "нет: объектов Backup для этого кластера нет",
    backupsLastCompleted: {
      one: "последний завершён {ago} · {n} объект Backup",
      few: "последний завершён {ago} · {n} объекта Backup",
      many: "последний завершён {ago} · {n} объектов Backup",
      other: "последний завершён {ago} · {n} объекта Backup",
    },
    backupsNoneCompleted: {
      one: "{n} объект Backup, ни один не завершён",
      few: "{n} объекта Backup, ни один не завершён",
      many: "{n} объектов Backup, ни один не завершён",
      other: "{n} объекта Backup, ни один не завершён",
    },
    schedulesUnknown: "расписания прочитать не удалось",
    suspendedWord: "приостановлено",
    specSeenFact: "Spec виден оператору",
    specSeenUnknownCnpg: "нельзя сказать: CNPG не пишет observedGeneration",
    fencedWord: "fenced",
    findingNotReady: "Кластер говорит, что он не Ready",
    findingArchivingFailing: "Архивация WAL не удаётся уже {ago}",
    findingFailedInstances: "Инстансы, которые оператор числит failed: {names}",
    findingSwitchover: "Идёт switchover: {from} → {to}",
    findingFailover: "Аварийное переключение с {from}",
    failoverExplained:
      "Это не плановое переключение: первичный инстанс пропал, и оператор повышает реплику, никого не спрашивая. Запись отклоняется, пока это не закончится.",
    findingPhaseUnwritten: "Оператор не записал статус для этого Cluster",
    phaseUnwrittenExplained:
      "Контроллер здесь ещё ничего не сверил: объект может быть новым, или контроллер не работает. Это не здоровый кластер, а кластер, о котором никто не отчитался.",
    findingFenced: "Изолированы вручную: {names}",
    backupNotCreated: "кластер не создал Backup и не сказал почему",
    fencedAllOne:
      "весь кластер заграждён через `*`, то есть все инстансы, включая те, которых CNPG ещё не перечислил; вынуть один, не сняв заграждение с остальных, нельзя",
    fencingVersionUnknown:
      "Обновите Cluster, чтобы получить resourceVersion перед изменением списка изолированных экземпляров.",
    rackSizeUnknown: "Неизвестно, сколько узлов задано для стойки.",
    refreshBeforeRetry:
      "Перед повтором обновите данные кластера и проверьте его состояние.",
    fencingUnknown:
      "в аннотации cnpg.io/fencedInstances записано то, что эта версия прочитать не может, поэтому неизвестно, какие инстансы заграждены; список пишется целиком, так что действие затёрло бы его",
    fencedUnknownWord: "заграждение не прочитано",
    findingFencedUnknown:
      "Аннотацию со списком заграждённых инстансов прочитать не удалось, поэтому неизвестно, остановлен ли хоть один.",
    fencedExplained:
      "В изолированном (fenced) инстансе Postgres остановлен, а под остаётся; это держит аннотация cnpg.io/fencedInstances. Снимите изоляцию, когда причина ушла.",
    findingHibernated: "В спячке",
    hibernatedExplained:
      "Поды удалены, PVC primary сохранён; аннотация cnpg.io/hibernation включена. «Разбудить» возвращает поды из этого PVC.",
    actionRestart: "Перезапустить",
    actionRestartExplained:
      "Поочерёдно, сначала реплики, primary последним, через отметку kubectl.kubernetes.io/restartedAt на Cluster. Каждый экземпляр перезапускается после того, как вернулся предыдущий.",
    actionReload: "Перечитать конфигурацию",
    actionReloadExplained:
      "Перечитывает postgresql.conf и pg_hba без перезапуска, через отметку cnpg.io/reloadedAt на Cluster.",
    actionBackup: "Бэкап сейчас",
    checkPreviousBackup: "Проверить предыдущий Backup",
    backupLookUp: "Проверить наличие Backup",
    backupNotListed:
      "В последнем списке этого Backup нет. Исходный запрос ещё может выполниться.",
    backupListUnread:
      "Не удалось прочитать список Backup в этом пространстве имён. Запрос не отправлен. Перед повтором проверьте список ещё раз.",
    backupClusterUnread:
      "Не удалось прочитать Cluster. Запрос не отправлен. Перед повтором проверьте Cluster ещё раз.",
    backupAccessUnknown:
      "Не удалось проверить право на создание Backup в этом пространстве имён. Запрос не отправлен.",
    backupObserved:
      "При проверке нашли Backup {name} в пространстве имён {namespace}. Перед новым запуском проверьте его текущее состояние через исходное подключение «{context}».",
    backupCheckFailed:
      "Не удалось проверить Backup, Cluster или право на создание Backup. Запрос не отправлен. Перед повтором проверьте ещё раз.",
    backupTargetChanged:
      "Исходный Cluster или способ резервного копирования больше недоступен. Запрос не отправлен. Обновите список перед повтором.",
    backupCreateDenied:
      "Кластер не разрешает вам создавать Backup в этом пространстве имён. Запрос не отправлен.",
    backupUnconfirmed:
      "На предыдущий запрос не пришёл ответ. Проверьте через исходное подключение «{context}», появился ли Backup {name} в пространстве имён {namespace}. Он ещё может появиться.",
    backupFound: "Backup найден",
    backupFinishCheck: "Завершить проверку без повтора",
    backupMethodGone:
      "Способ {method} больше недоступен. Перед новым запуском выясните, чем закончился предыдущий.",
    backupChecked:
      "Я не нашёл этот Backup. Повторить с тем же именем и способом.",
    backupSameMethod: "Чтобы повторить исходный запрос, выберите {method}.",
    backupListed:
      "На предыдущий запрос не пришёл ответ. Backup {name} в пространстве имён {namespace} уже есть в списке. Перед новым запуском проверьте его состояние через исходное подключение «{context}».",
    actionBackupExplained:
      "Создаёт объект Backup для этого кластера с методом {method}: он настроен в спецификации кластера. Оператор выполняет его и пишет результат на этом объекте.",
    noBackupMethod:
      "в спецификации кластера бэкап не настроен: нет ни spec.backup.barmanObjectStore, ни spec.backup.volumeSnapshot, ни плагина, так что Backup завершился бы ошибкой",
    actionFence: "Изолировать",
    actionFenceExplained:
      "Останавливает Postgres в этом инстансе, оставляя под, добавив его в cnpg.io/fencedInstances. Изоляция primary забирает с собой путь записи кластера.",
    actionUnfence: "Снять изоляцию",
    actionUnfenceExplained:
      "Убирает этот инстанс из cnpg.io/fencedInstances; Postgres в нём запускается снова.",
    actionHibernate: "Усыпить",
    actionHibernateExplained:
      "Удаляет все поды и сохраняет PVC primary, установив cnpg.io/hibernation в on. Пока кластер не разбудят, на нём ничего не отвечает.",
    actionWake: "Разбудить",
    actionWakeExplained:
      "Ставит cnpg.io/hibernation в off; оператор пересоздаёт поды из сохранённого PVC.",
    refusedPatch:
      "кластер отказывает вам в patch на clusters.postgresql.cnpg.io",
    refusedCreateBackup:
      "кластер отказывает вам в create на backups.postgresql.cnpg.io",
    notDuringSwitchover: "не во время switchover",
    confirmTitle: "{action} {target}?",
    actionDone: "{action}: выполнено на {cluster}",
    actionFailed: "{action} на {cluster} не прошло",
    noBackupObjects: "Объектов Backup нет ни в одном пространстве имён.",
    allBackupObjects: "Все объекты Backup списком",
    poolersUnknown: "Объекты Pooler прочитать не удалось",
    noPoolers: "Объектов Pooler нет ни в одном пространстве имён.",
    operatorLogs: "Логи контроллера",
    scyllaPageDescription:
      "Сначала оператор: контроллер, ScyllaDB Manager, NodeConfig, которые готовят локальные диски. Потом каждый ScyllaCluster как стойки и члены с тремя условиями Scylla, идущий апгрейд и задачи Manager, которые он объявляет.",
    scyllaOperatorExplained:
      "Оператор Scylla запускает один Deployment, scylla-operator, и согласует каждый ScyllaCluster. Ремонты и бэкапы выполняет ScyllaDB Manager, отдельный Deployment; без него они объявлены и никогда не выполняются.",
    couldNotReadScyllaClusters: "Не удалось прочитать объекты ScyllaCluster",
    nodeConfigsTab: "Конфигурации узлов",
    noScyllaClusters:
      "Объектов ScyllaCluster нет ни в одном пространстве имён. CRD установлены, но кластер ещё никто не запросил.",
    deploymentsUnreadable:
      "Объекты Deployment прочитать не удалось, поэтому неизвестно, работает ли оператор; это не значит, что его нет",
    scyllaOperatorNotFound:
      "ни у одного Deployment нет метки app.kubernetes.io/name=scylla-operator; CRD есть, а оператора может и не быть, и каждый ScyllaCluster останется без статуса",
    managerPresent: "ремонты и бэкапы могут выполняться",
    managerAbsent:
      "не установлен: spec.repairs и spec.backups игнорируются, а status.managerId остаётся пустым",
    canPatchScyllaClusters: "patch scyllaclusters",
    noStatusYet: "статуса ещё нет",
    upgradingWord: "апгрейд",
    conditionsNotWritten: "условия не записаны",
    conditionsUnsure: "оператор не уверен",
    rolledOut: "развёрнут",
    conditionsFact: "Условия",
    membersFact: "Члены",
    notWritten: "оператором не записано",
    specSeenUnknownScylla:
      "нельзя сказать: в этом чтении нет observedGeneration",
    specSeenYes: "да · observedGeneration {n} = generation {n}",
    specSeenBehind:
      "отстаёт: observedGeneration {observed}, generation {generation}",
    repairFact: "Ремонт",
    backupFact: "Бэкап",
    noneDeclared: "не объявлено",
    notDeclared: "не объявлено",
    taskInManager:
      "выполняется в ScyllaDB Manager; результаты там, а не на этом объекте",
    taskNoManager: "объявлено, но выполнять некому: нет Manager",
    rackUpdated: "{updated} из {members} на {version}",
    staleWord: "устарело: не согласовано после изменения spec",
    findingDegraded: "Degraded, словами оператора",
    findingUnavailable: "Не Available",
    findingProgressing: "Progressing",
    findingUpgrading: "Идёт rolling upgrade",
    findingUpgradingFromTo: "Идёт rolling-обновление: {from} → {to}",
    upgradeAtRack: "Сейчас на стойке {rack}, узел {node}.",
    findingStale: "Стойки, на которые оператор не смотрел после изменения spec",
    findingMembersMissing: "Члены не готовы",
    findingTasksWithoutManager:
      "Объявлены ремонты или бэкапы, но выполнять их некому: нет ScyllaDB Manager",
    findingConditionsUnwritten:
      "Оператор не записал условия для этого кластера",
    findingConditionsUnknown:
      "Оператор записал Unknown в условие, значит, он и сам не знает",
    membersNotWritten: {
      one: "объявлен {n}, а сколько готово, не записано",
      few: "объявлено {n}, а сколько готово, не записано",
      many: "объявлено {n}, а сколько готово, не записано",
      other: "объявлено {n}, а сколько готово, не записано",
    },
    findingNoStatus: "Оператор ещё ничего не записал на этот объект",
    actionRollingRestart: "Поочерёдный перезапуск",
    actionRollingRestartExplained:
      "Ставит новое значение в spec.forceRedeploymentReason. Оператор перезапускает члены по одному, сначала старшие ординалы, стойка за стойкой, каждый ждёт готовности предыдущего.",
    rollingRestartConfirm:
      "Ставит spec.forceRedeploymentReason на {cluster}. Оператор затем перезапускает {members} членов по одному, сначала старшие ординалы, стойка за стойкой; каждый ждёт готовности предыдущего. Когда член уже остановлен, отменить это нельзя.",
    actionScaleRack: "Масштабировать",
    actionScaleRackExplained:
      "Ставит racks[].members для этой стойки. Уменьшение выводит из строя сначала старшие ординалы, что переливает их данные и длится столько, сколько данных.",
    actionUpgrade: "Апгрейд",
    actionUpgradeExplained:
      "Ставит spec.version. Оператор обновляет стойку за стойкой, член за членом, сначала снимая снапшоты system и данных; ход пишется в status.upgrade.",
    membersInput: "Членов в {rack}",
    versionInput: "Версия ScyllaDB, например 2025.2.1",
    refusedPatchScylla:
      "кластер отказывает вам в patch на scyllaclusters.scylla.scylladb.com",
    notDuringUpgrade: "не во время апгрейда",
    nodeConfigsUnknown: "Объекты NodeConfig прочитать не удалось",
    noNodeConfigs:
      "Объектов NodeConfig нет. Локальные диски тогда такие, какими пришли узлы; оператор ничего не готовит.",
    nodeStatusesNotWritten:
      "оператор не записал статусы узлов, поэтому неизвестно, сколько узлов он настроил",
    nodesSetUp: "{tuned} {of} подготовлено",
  },
  tell: {
    askRollout: "Сообщить, когда развёртывание завершится",
    askPod: "Сообщить, когда он будет готов или упадёт",
    askJob: "Сообщить, чем закончится",
    askDrain: "Сообщить, когда узел будет освобождён",
    askDrainExplained:
      "Уведомление на рабочем столе, когда узел опустеет или освобождение прекратится.",
    askForward: "Сообщить, если проброс оборвётся",
    stopAsking: "Перестать наблюдать",
    watchingSince: "наблюдаем уже {ago}",
    lostSince: "потерян из виду {ago} назад",
    expired: "Истекло: сутки без ответа",
    empty: "Ничего не наблюдается",
    emptyHint:
      "Выберите «Сообщить…» в боковой панели пода, задания или рабочей нагрузки, в диалоге освобождения узла или у проброса порта: ответ придёт уведомлением и останется здесь.",
    dismiss: "Убрать",
    openWatching: "Открыть наблюдение",
    severalAnswered: {
      one: "{n} ответ на ваши вопросы",
      few: "{n} ответа на ваши вопросы",
      many: "{n} ответов на ваши вопросы",
      other: "{n} ответа на ваши вопросы",
    },
    full: "На этом кластере уже {max} наблюдений",
    fullBody:
      "Двенадцать на кластер, больше нельзя. Выберите, какое снять, или оставьте все и пропустите это.",
    keepAll: "Оставить все",
    swap: "Снять то, наблюдать это",
    pendingTarget: "Начать наблюдение за {name}?",
    watchNotStarted:
      "Не удалось подтвердить подключение. Наблюдение за {name} не началось.",
    saysRolledOut: "{name} развёрнут",
    saysAlreadyRolledOut: "{name} уже развёрнут: развёртывание не идёт",
    saysRolloutStalled: "{name}: развёртывание застряло",
    saysRolloutReplaced:
      "Объект {name} заменён. Подтвердить развёртывание не удалось",
    saysRolloutSuperseded:
      "Объект {name} снова изменился. Подтвердить развёртывание не удалось",
    saysRolloutPaused:
      "{name} на паузе: развёртывание продолжится, когда паузу снимут",
    saysReady: "{name} готов",
    saysCrashedAgain: "{name} снова упал",
    saysSucceeded: "{name} завершился успешно",
    saysFailed: "{name} завершился с ошибкой",
    saysDrained: "{name} освобождён",
    saysDrainStopped: "{name}: освобождение остановлено",
    saysDrainCancelled: "{name}: освобождение отменено",
    saysDrainFailed: "{name}: освобождение не удалось",
    saysDrainRefused: "{name}: кластер отказал в освобождении",
    saysDrainUnanswered:
      "Результат освобождения узла {name} неизвестен. Перед повторной попыткой проверьте состояние узла.",
    saysDrainCancelledUnanswered:
      "Освобождение узла {name} отменено. Перед повторной попыткой проверьте состояние узла.",
    saysRenewed: "{name}: сертификат обновлён",
    saysIssuanceFailed: "{name}: выпуск сертификата не удался",
    saysForwardDied: "Проброс к {name} оборвался",
    saysGone: "{name} исчез",
    saysLostSight: "{name} потерян из виду",
    saysTimedOut: "{name}: нет ответа за две минуты",
    afterRestart: "после перезапуска",
    afterScale: "после масштабирования до {n}",
    afterApply: "после применения",
    afterImage: "после смены образа",
    withinDeadline: "ждём ответа две минуты; его отсутствие тоже ответ",
    askRolloutShort: "развёртывание",
    askPodShort: "готов или упадёт",
    askJobShort: "чем кончится",
    askDrainShort: "освобождение",
    askRenewedShort: "обновление",
    askForwardShort: "не оборвётся",
  },
  auth: {
    started: "Вход",
    startedIn:
      "Завершите вход в {context} в браузере. Отмените, если закрыли вкладку.",
    waitingOn:
      "Ждём ответ на {uri}. Этот адрес должен быть разрешён у провайдера для этого клиента.",
    windowTitle: "Вход в {context}",
    windowFailed: "Не удалось открыть окно входа",
    windowFailedBody: "Попробуйте ещё раз.",
    cancelAlt: "Отменить вход",
    cancelled: "Вход отменён",
  },
  monitors: {
    tabMonitors: "Мониторы",
    tabConnection: "Подключение",
    couldNotReadSavedAddress:
      "Не удалось прочитать сохранённый адрес Prometheus.",
    savedAddressLabel: "сохранённый адрес",
    notConnectedShort: "не подключён",
    pageHint:
      "Каждый ServiceMonitor и PodMonitor: что он выбирает, какой Prometheus его подхватывает и действительно ли подключённый Prometheus собирает по нему метрики.",
    couldNotReadMonitors: "Не удалось прочитать мониторы",
    kindAbsent: "{kind} здесь быть не может: его CRD не установлен.",
    kindUnread: "Объекты {kind} не удалось прочитать: {reason}",
    prometheusKindAbsent:
      "CRD Prometheus оператора не установлен, поэтому здесь некому подхватывать мониторы. Подхват не оценивается.",
    noInstances:
      "В кластере нет объекта Prometheus, поэтому подхват не оценивается. Их может читать то, на что эта страница не смотрит: PrometheusAgent, оператор VictoriaMetrics, Grafana Alloy или коллектор OpenTelemetry.",
    instancesUnread:
      "Объекты Prometheus не удалось прочитать, поэтому неизвестно, какой экземпляр подхватывает монитор.",
    readyOf: "{ready} из {wanted} готово",
    readyUnknown: "готовность не записана",
    retention: "хранение {value}",
    notConnected:
      "К этому кластеру не подключён Prometheus. Выбор и подхват прочитаны из объектов; собираются ли метрики на самом деле, не проверено.",
    connectPrometheus: "Подключить в настройках",
    unanswered:
      "Подключённый Prometheus не ответил о своих целях: {reason}. Это не значит, что метрики не собираются: это неизвестно.",
    scrapeUnanswered:
      "Подключённый Prometheus не ответил о своих целях. Это не значит, что метрики не собираются: это неизвестно.",
    targetsRead: {
      one: "Сбор метрик по данным подключённого Prometheus · {n} цель",
      few: "Сбор метрик по данным подключённого Prometheus · {n} цели",
      many: "Сбор метрик по данным подключённого Prometheus · {n} целей",
      other: "Сбор метрик по данным подключённого Prometheus · {n} цели",
    },
    ofTotal: "из {total}",
    needAttention: {
      one: "{n} из {total} требует внимания",
      few: "{n} из {total} требуют внимания",
      many: "{n} из {total} требуют внимания",
      other: "{n} из {total} требуют внимания",
    },
    needAttentionSomeUnread: {
      one: "{n} требует внимания, а сколько их всего, эта учётная запись сосчитать не может",
      few: "{n} требуют внимания, а сколько их всего, эта учётная запись сосчитать не может",
      many: "{n} требуют внимания, а сколько их всего, эта учётная запись сосчитать не может",
      other:
        "{n} требуют внимания, а сколько их всего, эта учётная запись сосчитать не может",
    },
    someUnread:
      "Часть мониторов прочитать не удалось, так что это не вся картина",
    allScraped: {
      one: "{n} монитор, метрики собираются",
      few: "{n} монитора, метрики собираются по всем",
      many: "{n} мониторов, метрики собираются по всем",
      other: "{n} монитора, метрики собираются по всем",
    },
    noMonitors: "0 мониторов",
    scrapeUnchecked: {
      one: "{n} монитор, собираются ли метрики, не проверено",
      few: "{n} монитора, собираются ли метрики, не проверено",
      many: "{n} мониторов, собираются ли метрики, не проверено",
      other: "{n} монитора, собираются ли метрики, не проверено",
    },
    filterMonitors: "Фильтр по имени или пространству имён",
    filterMonitorsLabel: "Фильтровать мониторы по имени или пространству имён",
    none: "В кластере нет ни одного ServiceMonitor или PodMonitor.",
    noneInScope: "В этой области нет ни одного ServiceMonitor или PodMonitor.",
    showAllNamespaces: "Показать все пространства имён",
    pickOne: "Выберите монитор слева.",
    noneMatch: "Ни один монитор не подходит под фильтр.",
    chipAll: "все",
    chipBroken: "сломано",
    chipWaiting: "ждёт",
    chipScraped: "собираются",
    chipUnchecked: "не проверено",
    groupBroken: "Сломано",
    groupWaiting: "Ждёт",
    groupScraped: "Собираются",
    groupUnchecked: "Не проверено",
    keysMove: "↑↓ выбор",
    keysOpen: "↵ открыть объект",
    rowSelectsNothing: "ничего не выбирает",
    rowNotPickedUp: "не подхвачен",
    rowDownOf: "{down} из {total} down",
    rowUnscraped: "{n} из {total} обнаружено, метрики ещё не собраны",
    rowNoTargets: "целей ещё нет",
    rowUnknown: "неизвестно",
    rowNotChecked: "не проверено",
    rowUp: "{n} up",
    scrapedAgo: "{ago} назад",
    openObject: "Открыть",
    targetsInPrometheus: "Цели в Prometheus",
    verdictSelectsNothing:
      "Не выбирает ни одного Service, собирать метрики не с чего.",
    verdictSelectsNothingBody:
      "{selector} ничему не соответствует в {namespace}.",
    verdictSelectionUnread: "Что он выбирает, посчитать не удалось.",
    verdictSelectorUnevaluable: "Его селектор не вычисляется.",
    verdictNotPickedUp: "Ни один Prometheus его не выбирает.",
    verdictNoInstances:
      "Выбран. В кластере нет объекта Prometheus, который бы его подхватил; читает ли его что-то другое, не оценивается.",
    verdictPickedUpUnknown: "Подхватывает ли его Prometheus, неизвестно.",
    verdictDown: "{down} {of} down.",
    verdictDownSince: "{down} {of} down с {since}.",
    ofTargets: {
      one: "из {n} цели",
      few: "из {n} целей",
      many: "из {n} целей",
      other: "из {n} цели",
    },
    prometheusSays: "Prometheus говорит",
    verdictNoTargets: "Подхвачен, но у Prometheus для него ещё нет целей.",
    verdictUp: {
      one: "{n} цель в состоянии up, метрики собраны {ago} назад.",
      few: "{n} цели в состоянии up, метрики собраны {ago} назад.",
      many: "{n} целей в состоянии up, метрики собраны {ago} назад.",
      other: "{n} цели в состоянии up, метрики собраны {ago} назад.",
    },
    nothingToDo: "Делать здесь нечего.",
    verdictUnscraped:
      "Подхвачен. {n} из {total} обнаружено, метрики ещё не собраны.",
    unscrapedSettles:
      "Prometheus видит цели, но ещё не прошёл по ним полный круг. Только что появившийся пул приходит в норму сам.",
    verdictNotChecked:
      "Выбран и подхвачен. Собираются ли метрики, не проверено.",
    verdictNoKind:
      "Выбран. Подхватить его здесь некому: CRD Prometheus оператора не установлен.",
    lastHour: "Последний час",
    perCell: "1 мин на ячейку",
    heartbeatUnread: "Историю прочитать не удалось: {reason}",
    downCount: "{n} down",
    upCount: "{n} up",
    sinceTime: "с {time}",
    moreLanes: "ещё {n}",
    selects: "Выбирает",
    selectsServices: {
      one: "{n} объект Service",
      few: "{n} объекта Service",
      many: "{n} объектов Service",
      other: "{n} объекта Service",
    },
    noServicesIn: "ни одного Service в {namespace}",
    notCounted: "поды, здесь не считаются",
    selectionUnread:
      "Список Service получить не удалось, поэтому неизвестно, что он выбирает: {reason}",
    selectorUnevaluable:
      "Такой селектор Kubernetes не соберёт (ключ отсутствует или пуст, оператор не из In, NotIn, Exists и DoesNotExist, In или NotIn без значений, Exists или DoesNotExist со значениями или поле не того типа), поэтому что он выбирает, сказать нельзя: {selector}",
    endpoints: "Эндпоинты",
    everyInterval: "каждые {interval}",
    chipLabel: "метка",
    chipPort: "порт",
    chipPath: "путь",
    chipEvery: "каждые",
    pickedUpBy: "Подхватывает",
    pickedUpCount: {
      one: "{n} Prometheus",
      few: "{n} Prometheus",
      many: "{n} Prometheus",
      other: "{n} Prometheus",
    },
    notPickedUp:
      "ни один serviceMonitorSelector или podMonitorSelector не совпадает с ним в пространстве имён, за которым этому Prometheus разрешено следить",
    pickedUpUnknown:
      "подхватывает ли его Prometheus, зависит от меток пространств имён, которые не удалось прочитать: {reason}",
    pickedUpUnevaluable:
      "у {prometheus} селектор, который Kubernetes не соберёт, поэтому подхватывает ли он его, сказать нельзя",
    notJudged: "не оценивается",
    picksUp: "подхватывает",
    picksUpAll: "все мониторы во всех пространствах имён",
    picksUpOwn: "все мониторы в своём пространстве имён",
    picksUpMatching: "мониторы по {selector}",
    picksUpEvery: "все мониторы",
    picksUpNone: "никакие мониторы: селектор для них не задан",
    picksUpUnevaluable: "мониторы по селектору, который Kubernetes не соберёт",
    inNamespacesMatching: "в пространствах имён по {selector}",
    inEveryNamespace: "во всех пространствах имён",
    inItsOwnNamespace: "в своём пространстве имён",
    targets: "Цели",
    health: "Состояние",
    scrapeUrl: "Адрес сбора метрик",
    lastScrape: "Последний сбор",
    lastError: "Последняя ошибка",
    noTargetYet: "пока нет",
    noTargets:
      "Оператор не записал для него ни одной цели: за именованным портом нет эндпоинта, или цели записаны для другого Prometheus, а не для подключённого.",
    moreTargets: {
      one: "ещё {n} цель",
      few: "ещё {n} цели",
      many: "ещё {n} целей",
      other: "ещё {n} цели",
    },
    notChecked: "не проверено",
    mostLikely: "Скорее всего",
    hintLoopbackWhy:
      "kubeadm привязывает {component} к 127.0.0.1, поэтому снаружи узла до :{port} не достучаться.",
    hintLoopbackHow:
      "Задайте {flag} в манифесте статического пода в /etc/kubernetes/manifests или выключите этот монитор в чарте.",
    hintRefusedWhy: "На :{port} по этому адресу никто не слушает.",
    hintRefusedHow:
      "Проверьте, на каком порту процесс на самом деле отдаёт метрики и указывает ли на него имя порта Service в мониторе.",
    hintNotFoundWhy:
      "Service отвечает, путь нет: на порту {port} никто не отдаёт {path}.",
    hintNotFoundHow:
      "Проверьте, что отдаёт приложение: другой порт, другой путь или метрик нет вовсе. Монитор на Service, который не предназначен для сбора метрик, только засоряет каждый список алертов.",
    hintUnauthorizedWhy:
      "Эндпоинт требует учётные данные, которых Prometheus при сборе метрик не передаёт.",
    hintUnauthorizedHow:
      "Задайте эндпоинту bearerTokenFile или basicAuth в мониторе или откройте путь метрик для ServiceAccount, под которым работает Prometheus.",
    hintTlsWhy:
      "TLS-рукопожатие не прошло: Prometheus не доверяет сертификату.",
    hintTlsHow:
      "Укажите правильный CA в tlsConfig.ca или задайте insecureSkipVerify на эндпоинте, если сертификат самоподписан намеренно.",
    hintTimeoutWhy: "Цель не ответила за время scrapeTimeout.",
    hintTimeoutHow:
      "NetworkPolicy между Prometheus и подом или эндпоинт, который отдаёт метрики дольше scrapeTimeout.",
    hintDnsWhy: "Имя в адресе сбора метрик не разрешается.",
    hintDnsHow:
      "Исчез Service или под, на который указывал монитор, или эндпоинт называет хост, который Prometheus не может найти.",
    hintSelectsNothingWhy:
      "Ни у одного Service в {namespace} нет метки {selector}.",
    hintSelectsNothingHow:
      "Сравните селектор с метками Service, для которого писали монитор. Метка, которую ставит приложение, обычно та, что выбрал Helm-чарт, а не та, что вы помните.",
    hintPodPortWhy:
      "Поды подходят, но ни у одного нет порта контейнера с именем {port}.",
    hintPodPortHow:
      "Назовите порт в спецификации пода или направьте PodMonitor на порт, который контейнер действительно объявляет.",
    hintNoEndpointsWhy:
      "Service есть, но за портом {port} нет ни одного эндпоинта.",
    hintNoEndpointsHow:
      "Поды за Service не готовы, или имя порта Service в мониторе не совпадает ни с одним портом, который Service объявляет.",
    copyForAgent: "Скопировать для агента",
    copiedForAgent: "Монитор, находки и подсказка скопированы",
    searchError: "Найти ошибку",
    askedOfPrometheus: "Запрос к Prometheus",
    copyQuery: "Копировать",
    openInPrometheus: "Открыть в Prometheus",
    noAddress: "Адрес для этого кластера не задан.",
    bearerToken: "bearer-токен",
    editInSettings: "Изменить в настройках",
  },
  slow: {
    panel: "Почему медленно",
    title: "Почему медленно",
    hint: "Что приложение измерило о своём окне за последнюю минуту. Это про Rubick, а не про кластер.",
    tooltip:
      "Окно самого Rubick за последнюю минуту подвисало: отвечало с опозданием. Это про приложение, а не про кластер. Нажмите, чтобы узнать почему.",
    stalls: {
      one: "{n} подвисание интерфейса",
      few: "{n} подвисания интерфейса",
      many: "{n} подвисаний интерфейса",
      other: "{n} подвисания интерфейса",
    },
    stallsLabel: "Подвисания интерфейса",
    stallsValue: {
      one: "{n} подвисание, самое долгое {longest} мс",
      few: "{n} подвисания, самое долгое {longest} мс",
      many: "{n} подвисаний, самое долгое {longest} мс",
      other: "{n} подвисания, самое долгое {longest} мс",
    },
    sourceLongTask: "Подвисание: окно не отвечало 50 мс или дольше.",
    sourceFrameGap:
      "Подвисание: окно нарисовало кадр с опозданием на 50 мс или больше.",
    happeningLabel: "Что происходило",
    stallMs: "{ms} мс",
    inputTyping: "Ввод в поле «{field}»",
    inputTypingUnnamed: "Ввод в поле",
    inputKey: "Клавиша {key}",
    inputClick: "Нажатие на «{target}»",
    inputClickUnnamed: "Нажатие",
    inputNone:
      "Перед этим ничего не нажимали: работа самого приложения, например пачка watch или пришедший ответ",
    listsLabel: "Большие списки на экране",
    listRows: {
      one: "{n} строка {label}",
      few: "{n} строки {label}",
      many: "{n} строк {label}",
      other: "{n} строк {label}",
    },
    listRowsPlain: {
      one: "{n} строка",
      few: "{n} строки",
      many: "{n} строк",
      other: "{n} строк",
    },
    noBigList:
      "Ни одной таблицы из тех, что здесь считаются, длиннее тысячи строк.",
    listsWhy:
      "Каждая пачка watch фильтруется и сортируется по всему списку, а поиск перечитывает каждую строку.",
    answerLabel: "Самый большой ответ",
    answerRows: {
      one: "{n} строка от {command}",
      few: "{n} строки от {command}",
      many: "{n} строк от {command}",
      other: "{n} строк от {command}",
    },
    noBigAnswer:
      "Ни одного ответа из тех, что здесь считаются, длиннее тысячи строк.",
    answerWhy:
      "Большой ответ разбирается в главном потоке до того, как что-то можно нарисовать.",
    whatToDo:
      "Сузьте область пространств имён или поиск: список и его ответы уменьшаются вместе с ними. Чтобы увидеть время по командам и отрисовкам, включите запись в диагностике.",
    notCounted:
      "Строки логов и пачки watch выше не учитываются, поэтому при подвисании на вкладке логов или во время повторной синхронизации обе строки останутся пустыми.",
    openRecorder: "Открыть Настройки › Диагностика",
  },

  alerts: {
    tabAlerts: "Алерты",
    pageHint:
      "Каждый PrometheusRule: какой Prometheus его подхватывает, загрузил ли он правила и что горит прямо сейчас.",
    couldNotRead: "Не удалось прочитать правила",
    kindUnread: "Объекты PrometheusRule не удалось прочитать: {reason}",
    none: "В кластере нет ни одного PrometheusRule.",
    noneInScope: "В этой области нет ни одного PrometheusRule.",
    pickOne: "Выберите объект правил слева.",
    noneMatch: "Ни один объект правил не подходит под фильтр.",
    objects: {
      one: "{n} объект правил",
      few: "{n} объекта правил",
      many: "{n} объектов правил",
      other: "{n} объектов правил",
    },
    firingNow: {
      one: "{n} алерт горит {where}",
      few: "{n} алерта горят {where}",
      many: "{n} алертов горят {where}",
      other: "{n} алертов горят {where}",
    },
    inRuleObjects: {
      one: "в {n} объекте правил",
      few: "в {n} объектах правил",
      many: "в {n} объектах правил",
      other: "в {n} объектах правил",
    },
    quietNow: {
      one: "{n} объект правил, ничего не горит",
      few: "{n} объекта правил, ничего не горит",
      many: "{n} объектов правил, ничего не горит",
      other: "{n} объектов правил, ничего не горит",
    },
    brokenCount: {
      one: "{n} сломан",
      few: "{n} сломаны",
      many: "{n} сломаны",
      other: "{n} сломаны",
    },
    notConnected:
      "К этому кластеру не подключён Prometheus. Подхват прочитан из объектов; загружены ли правила и горят ли, не проверено.",
    unanswered:
      "Подключённый Prometheus не ответил про свои правила: {reason}. Горит ли что-то, неизвестно, а не пусто.",
    rulesUnanswered:
      "Подключённый Prometheus не ответил про свои правила. Горит ли что-то, неизвестно, а не пусто.",
    rulesLoaded: {
      one: "{n} алертящее правило загружено на подключённом Prometheus",
      few: "{n} алертящих правила загружено на подключённом Prometheus",
      many: "{n} алертящих правил загружено на подключённом Prometheus",
      other: "{n} алертящих правил загружено на подключённом Prometheus",
    },
    groupFiring: "Горит",
    groupBroken: "Сломано",
    groupPending: "Ждёт",
    groupQuiet: "Тихо",
    groupUnchecked: "Не проверено",
    rowFiring: {
      one: "горит {n} алерт",
      few: "горят {n} алерта",
      many: "горят {n} алертов",
      other: "горят {n} алерта",
    },
    rowPending: {
      one: "ждёт {n} алерт",
      few: "ждут {n} алерта",
      many: "ждут {n} алертов",
      other: "ждут {n} алерта",
    },
    rowNotLoaded: "не загружен",
    rowPartlyLoaded: {
      one: "{n} правило не загружено",
      few: "{n} правила не загружены",
      many: "{n} правил не загружены",
      other: "{n} правила не загружены",
    },
    aboutUnread: "Не удалось прочитать, горит ли что-то про этот объект.",
    aboutUnreachable: "Подключённый Prometheus не ответил: {reason}",
    markUnchecked: {
      one: "{n} объект правил не проверен",
      few: "{n} объекта правил не проверены",
      many: "{n} объектов правил не проверены",
      other: "{n} объекта правил не проверены",
    },
    markBroken: {
      one: "{n} объект правил требует внимания",
      few: "{n} объекта правил требуют внимания",
      many: "{n} объектов правил требуют внимания",
      other: "{n} объекта правил требуют внимания",
    },
    rowNotEvaluated: "загружено, ни разу не считано",
    rowEvalError: "ошибка вычисления",
    rowQuiet: "тихо",
    rowRecordingOnly: "только recording-правила",
    recordingOnly:
      "Только recording-правила. Prometheus перечисляет их отдельно от алертов, и здесь ничего не горит.",
    filter: "Фильтр по имени, пространству имён или алерту",
    filterLabel:
      "Фильтровать объекты правил по имени, пространству имён или алерту",
    ruleCount: {
      one: "{n} правило",
      few: "{n} правила",
      many: "{n} правил",
      other: "{n} правил",
    },
    recordingCount: {
      one: "{n} recording-правило",
      few: "{n} recording-правила",
      many: "{n} recording-правил",
      other: "{n} recording-правил",
    },
    inPrometheus: "Алерты в Prometheus",
    notPickedUp:
      "ни один ruleSelector не совпадает с ним в пространстве имён, за которым этому Prometheus разрешено следить",
    loaded: "Загружен",
    notLoadedShort: "не загружен",
    loadedOf: "{n} из {total}",
    notLoaded:
      "У подключённого Prometheus нет файла правил с именем этого объекта: оператор его не записал или записал для другого Prometheus, не того, что подключён.",
    chipFile: "файл",
    rules: "Правила",
    verdictFiring: {
      one: "{n} алерт горит {from}.",
      few: "{n} алерта горят {from}.",
      many: "{n} алертов горят {from}.",
      other: "{n} алертов горят {from}.",
    },
    fromRules: {
      one: "из {n} правила",
      few: "из {n} правил",
      many: "из {n} правил",
      other: "из {n} правил",
    },
    verdictNotPickedUp:
      "Ни один Prometheus его не подхватывает, ни одно из его правил не вычисляется.",
    verdictNotLoaded: "Подхвачен, но подключённый Prometheus его не загрузил.",
    verdictPartlyLoaded: {
      one: "{n} правила этого объекта нет в подключённом Prometheus.",
      few: "{n} правил этого объекта нет в подключённом Prometheus.",
      many: "{n} правил этого объекта нет в подключённом Prometheus.",
      other: "{n} правил этого объекта нет в подключённом Prometheus.",
    },
    verdictNotEvaluated: "{rule} загружено и ни разу не считано.",
    notEvaluated:
      "Prometheus сообщает здоровье этого правила как unknown: так он отвечает о правиле, которое загрузил и ещё ни разу не выполнил.",
    verdictEvalError: "{rule} не вычисляется.",
    verdictPending: {
      one: "{n} алерт ждёт {from}, ещё не прошёл свой for.",
      few: "{n} алерта ждут {from}, ещё не прошли свой for.",
      many: "{n} алертов ждут {from}, ещё не прошли свой for.",
      other: "{n} алертов ждут {from}, ещё не прошли свой for.",
    },
    verdictNotChecked: "Подхвачен. Загружен ли и горит ли, не проверено.",
    verdictQuiet: {
      one: "{n} правило загружено и вычисляется, ничего не горит.",
      few: "{n} правила загружены и вычисляются, ничего не горит.",
      many: "{n} правил загружены и вычисляются, ничего не горит.",
      other: "{n} правил загружены и вычисляются, ничего не горит.",
    },
    notInPrometheus: "нет в Prometheus",
    since: "с {time} · {ago}",
    moreAlerts: {
      one: "ещё {n} алерт",
      few: "ещё {n} алерта",
      many: "ещё {n} алертов",
      other: "ещё {n} алерта",
    },
    aboutFiring: {
      one: "{n} алерт горит про этот объект",
      few: "{n} алерта горят про этот объект",
      many: "{n} алертов горят про этот объект",
      other: "{n} алертов горят про этот объект",
    },
    aboutPending: {
      one: "{n} алерт ждёт про этот объект",
      few: "{n} алерта ждут про этот объект",
      many: "{n} алертов ждут про этот объект",
      other: "{n} алертов ждут про этот объект",
    },
    openAlerts: "Все алерты",
    backToSearch: "назад к поиску",
    readAsAnAlert: "Прочитано как алерт",
    unnamedAlert: "алерт без имени",
    formatAlertmanager: "Alertmanager",
    formatSubject: "Заголовок Alertmanager",
    formatGrafana: "Grafana",
    formatDatadog: "Datadog",
    cluster: "Кластер",
    namespace: "Namespace",
    object: "Объект",
    container: "Контейнер",
    firedSince: "С",
    ignored: "Пропущено",
    notNamed: "не назван",
    notDated: "алерт не называет времени, поэтому окно открывать не по чему",
    nothingSaysAKind: "в этом тексте не назван вид ресурса",
    namesTheMonitoring: "называет сторону мониторинга, а не кластер",
    noClusterNamed: "здесь не назван кластер. Какой из ваших?",
    clusterNotYours: "такого кластера у вас нет. Какой имелся в виду?",
    clustersUnread: "не удалось прочитать ваши кластеры: {reason}",
    clustersReading: "читаем ваши кластеры…",
    clusterOnlyInHost:
      "кластер не назван ни одной меткой; это хост из Source. Какой из ваших?",
    whichIsTheNamespace:
      "в этой строке нет ключей. Что из этого пространство имён?",
    noKeysToReadItBy: "нет ключа, по которому это читать",
    namesSeveral: {
      one: "назван {n} объект. Он нужен?",
      few: "названо {n} объекта. Какой нужен?",
      many: "названо {n} объектов. Какой нужен?",
      other: "названо {n} объекта. Какой нужен?",
    },
    theSubject: "о чём алерт",
    alsoNamed: "тоже упомянут",
    whyNamedExactly: "назван точно",
    whyNameAppears: "слово из алерта есть в этом имени",
    whyInSourceHost: "его имя есть в хосте Source",
    whyYours: "ваш",
    fromTheSourceHost: "догадка по хосту Source",
    byShape: "по форме",
    guessedFromShape:
      "В этой строке не сказано, где какое поле. То, что выше, распознано по форме, и стоит проверить перед открытием.",
    theAlertsWords: "Слова алерта. Приложение их не проверяло.",
    noPageForKind: "для {kind} в приложении нет страницы",
    noNamespaceToOpenBy:
      "здесь не названо пространство имён, в котором находится этот {kind}",
    grouped: {
      one: "в сообщении {n} алерт, и поля ниже относятся к нему",
      few: "в сообщении {n} алерта, и поля ниже относятся к первому из них",
      many: "в сообщении {n} алертов, и поля ниже относятся к первому из них",
      other: "в сообщении {n} алерта, и поля ниже относятся к первому из них",
    },
    openThis: "Открыть {kind} {name}",
    openIt: "Открыть",
    orTheNamespace: "или пространство имён {namespace}",
    saidAt: "{name} сказал в {when}, {ago} назад",
    dismiss: "Скрыть",
    readAgo: "прочитано {ago} назад",
    readJustNow: "Что приложение прочитало только что:",
    readNoStatus: "прочитан; у этого вида нет состояния",
    stillReading: "Приложение ещё читает.",
    objectUnread: "Приложение не смогло прочитать: {error}",
    alertWords:
      "alert alertmanager pagerduty grafana datadog paste incident алерт инцидент вставить",
  },

  vendor: {
    ciliumGives:
      "все сетевые политики Cilium и то, принял ли их агент: отвергнутая политика ничего не применяет и выглядит точно так же, как рабочая",
    argocdGives:
      "каждое Application с тем, что у него не применяется, и какие объекты разошлись с git",
    scyllaGives:
      "каждый кластер ScyllaDB как стойки и члены с тремя условиями Scylla, ход апгрейда и задачи Manager, и настоящие ручки оператора",
    cloudnativepgGives:
      "каждый кластер Postgres словами CloudNativePG: фаза, primary, инстансы, архивация WAL и бэкапы из объектов Backup, и настоящие ручки оператора",
    awsGives:
      "настоящую target group ALB за Service и то, что контроллер не смог применить",
    azureGives:
      "какая pod identity к каким подам привязана и что ingress App Gateway велено не трогать",
    certManagerGives:
      "почему сертификат не обновился, прямо с того объекта, на котором всё сорвалось",
    externalSecretsGives:
      "какой ExternalSecret должен записать Secret и почему синхронизация не завершилась",
    kedaGives:
      "какие нагрузки масштабирует KEDA, условия и триггеры scaler и есть ли у его HPA текущие метрики",
    fluxGives:
      "что Flux применяет, откуда применяет и где остановившаяся выгрузка тихо заморозила кластер",
    googleCloudGives:
      "что сказали балансировщику GKE и на каких доменах застрял сертификат, управляемый Google",
    ingressNginxGives:
      "аннотации, прочитанные как поведение, а не как стена строк",
    istioGives:
      "VirtualService и DestinationRule, прочитанные как маршрутизация, а не как сырые ресурсы",
    lokiGives: "логи за время до того, как появился текущий под",
    prometheusGives:
      "историю нагрузки, заполненность томов и трафик подов и рабочих нагрузок по адресу, а если в нём есть ряды OpenCost, то и стоимость кластера; каждый ServiceMonitor и PodMonitor с тем, кого он выбирает, какой Prometheus его подхватывает и скрейпится ли он на самом деле; каждый PrometheusRule с тем, загрузил ли его подключённый Prometheus и что по нему горит, и алерты про сам объект на его странице",
    traefikGives:
      "каждый хост, который отдаёт этот кластер, и где каждый обрывается",
  },

  /**
   * What an integration says about a vendor's own setting.
   *
   * Its own section because `vendor` is one blurb per extension and a test
   * holds it to exactly that: a key there with no vendor behind it reads as
   * copy for something the app no longer offers.
   */
  readings: {
    govBothClauses: "{first} и {second}",
    govNoReading: "нет показаний",
    govAgainstTarget: "при цели {target}",
    caBundleNamed: "набор {name}",
    govMetricFrom: "метрика {source}",
    govBudgetKeeps: "держит {rule}; {room}",
    storyChanged: "{changes} {when}: {counts}.",
    storyChangedOnly: "{changes} {when}.",
    storyPods: "Поды {when}: {counts}.",
    storyPod: "Под {when}: {counts}.",
    storyPodsQuiet: "Поды {when}: ничего не происходило.",
    storyPodQuiet: "Под {when}: ничего не происходило.",
    storyScheduled: "запланировано {n}",
    storyPulled: "скачано {n}",
    storyStarted: "запущено {n}",
    storyStopped: "остановлено {n}",
    storyCountsJoin: "{first}, {rest}",
    changesRollouts: {
      one: "{n} развёртывание",
      few: "{n} развёртывания",
      many: "{n} развёртываний",
      other: "{n} развёртывания",
    },
    changesScales: {
      one: "{n} масштабирование",
      few: "{n} масштабирования",
      many: "{n} масштабирований",
      other: "{n} масштабирования",
    },
    changesBoth: "{rollouts} и {scales}",
    storyJob: "Отработало {when}: {created}, завершено {completed}.",
    storyQuiet: "{reasons} {when}. Больше сказать нечего.",
    storyCrash:
      "Контейнер раз за разом падает: kubelet откладывает его перезапуск, {count}: {detail}",
    storyStartFailed: "Контейнер не запустился {count}: {detail}",
    storyPull: "Образ не скачался {count}: {detail}",
    storySchedulingSame:
      "Не назначается на узел, один и тот же ответ {count}: {detail}",
    storySchedulingVaried:
      "Не назначается на узел, разных ответов {when}: {k}, последний: {detail}",
    storyProbe: "Проверки не прошли {count}: {detail}",
    storyPressure: "Нехватка ресурсов {count}: {detail}",
    storyVolumeTrouble: "Проблема с томом {count}: {detail}",
    storyJobTrouble: "Проблема с Job {count}: {detail}",
    storyScaling: "Проблема автомасштабирования {count}: {detail}",
    storyNode: "Проблема узла {count}: {detail}",
    storyRolloutTrouble: "Проблема развёртывания {count}: {detail}",
    storyTrouble: "{reason} {count}: {detail}",
    whenWithin: "за {span}",
    whenSince: "с {first}",
    countWithin: "{times} за {span}",
    countSince: "{times} с {first}, последний раз в {last}",
    countBoth: "{within} и {earlier}",
    storyStillHappening: "продолжается",
    storySettled: "прекратилось",
    storyStateUnknown: "неизвестно",
    storyNoWarningsRead: "предупреждений не прочитано",
    storyNoWarningsReadNarrowed:
      "Среди прочитанных событий предупреждений нет. Фильтр по типу или поиск убрал часть событий, так что более раннее предупреждение могло быть.",
    storyNoWarningsReadCut:
      "Среди прочитанных событий предупреждений нет. Чтение остановилось на лимите, не дойдя до начала этого окна, так что более старое предупреждение могло быть.",
    storyUndatedHint:
      "У предупреждения в этой истории нет времени, поэтому нельзя сказать, закончилось ли оно.",
    storyReachesBack: "{span}, начиная до этого окна",
    lastSeenStripUnread:
      "Заштрихованная часть старше самых новых событий, которые удалось прочитать. Там никто не смотрел, это не тишина.",
    storyEndedWithObject: "закончилось с ним",
    storyEndedWithObjectHint:
      "Объект {kind} {name}, о котором эти события, заменён другим объектом с тем же именем, поэтому с ним больше ничего не произойдёт.",
    storyEndedGoneHint:
      "Объект {kind} {name}, о котором эти события, удалён, и другого с этим именем нет, поэтому с ним больше ничего не произойдёт.",
    refusedToRead: "Ваш доступ не позволяет читать {kind} {name}.",
    listNoticeWaiting:
      "есть изменения · покажем, когда указатель уйдёт с таблицы",
    namedRowsOnly: {
      one: "Показана только {n} строка, которую Обзор отметил как требующую внимания.",
      few: "Показаны только {n} строки, которые Обзор отметил как требующие внимания.",
      many: "Показаны только {n} строк, которые Обзор отметил как требующие внимания.",
      other:
        "Показаны только {n} строки, которые Обзор отметил как требующие внимания.",
    },
    namedRowsMissing: {
      one: "{n} из них сейчас нет в этом списке.",
      few: "{n} из них сейчас нет в этом списке.",
      many: "{n} из них сейчас нет в этом списке.",
      other: "{n} из них сейчас нет в этом списке.",
    },
    namedRowsUnread: {
      one: "{n} из них нет среди строк, которые удалось прочитать.",
      few: "{n} из них нет среди строк, которые удалось прочитать.",
      many: "{n} из них нет среди строк, которые удалось прочитать.",
      other: "{n} из них нет среди строк, которые удалось прочитать.",
    },
    namedRowsShowAll: "Показать все",
    earlierObject: "прежний объект",
    earlierObjectHint:
      "О прежнем объекте {kind} с именем {name}. После него это имя занял другой объект, и эти события не о нём.",
    goneObject: "удалён",
    goneObjectHint:
      "Об объекте {kind} с именем {name}, которого больше нет. Сейчас под этим именем ничего нет.",
    podStatusNotAsked: {
      one: "Выходы ещё {n} пода не на этой шкале, потому что его не спрашивали.",
      few: "Выходы ещё {n} подов не на этой шкале, потому что их не спрашивали.",
      many: "Выходы ещё {n} подов не на этой шкале, потому что их не спрашивали.",
      other:
        "Выходы ещё {n} подов не на этой шкале, потому что их не спрашивали.",
    },
    timesSeen: {
      one: "{n} раз",
      few: "{n} раза",
      many: "{n} раз",
      other: "{n} раза",
    },
    jobsCreated: {
      one: "создан {n} объект Job",
      few: "создано {n} объекта Job",
      many: "создано {n} объектов Job",
      other: "создано {n} объекта Job",
    },
    storyDone: "завершено",
    podsOf: {
      one: "под из {name}",
      few: "поды {name}",
      many: "поды {name}",
      other: "поды {name}",
    },
    groupedByName:
      "Сгруппированы по сгенерированному суффиксу в именах подов. Ни одно событие контроллера в этом окне не называет владельца этих подов.",
    fromPodStatus: "из статуса пода, не событие",
    lastSeen: "последнее {ago} назад",
    podStatusReading: {
      one: "Читаем завершения {n} пода…",
      few: "Читаем завершения {n} подов…",
      many: "Читаем завершения {n} подов…",
      other: "Читаем завершения {n} подов…",
    },
    podStatusUnread: {
      one: "Статус {n} пода не прочитан; его завершения на этой шкале нет.",
      few: "Статус {n} подов не прочитан; их завершений на этой шкале нет.",
      many: "Статус {n} подов не прочитан; их завершений на этой шкале нет.",
      other: "Статус {n} пода не прочитан; их завершений на этой шкале нет.",
    },
    containerExited: "{container} завершился с кодом {code}",
    lastSeenStrip:
      "Когда каждое событие видели в последний раз, по всему окну.",
    storiesExplained:
      "История объединяет события одного объекта за это окно. Предупреждения идут первыми, а сводка строится только из счётчиков и времени самих событий, без догадок.",
    membersFolded: {
      one: "{n} объект",
      few: "{n} объекта",
      many: "{n} объектов",
      other: "{n} объекта",
    },
    twoWord: "Две",
    threeWord: "Три",
    warnUndoThis: {
      one: "{count} вещь отменит это.",
      few: "{count} вещи отменят это.",
      many: "{count} вещей отменят это.",
      other: "{count} вещей отменят это.",
    },
    warnUndoApply: {
      one: "{count} вещь отменит это применение.",
      few: "{count} вещи отменят это применение.",
      many: "{count} вещей отменят это применение.",
      other: "{count} вещей отменят это применение.",
    },
    warnRevertCount: {
      one: "{count} вещь вернёт это число обратно.",
      few: "{count} вещи вернут это число обратно.",
      many: "{count} вещей вернут это число обратно.",
      other: "{count} вещей вернут это число обратно.",
    },
    rowsOfTotal: {
      one: "{shown} из {n} объекта {kind}",
      few: "{shown} из {n} объектов {kind}",
      many: "{shown} из {n} объектов {kind}",
      other: "{plural}: {shown} из {n}",
    },
    objectCount: {
      one: "{n} объект {kind}",
      few: "{n} объекта {kind}",
      many: "{n} объектов {kind}",
      other: "{plural}: {n}",
    },
    rowsWhereAnswered: {
      one: "{n} объект {kind} из ответивших пространств имён",
      few: "{n} объекта {kind} из ответивших пространств имён",
      many: "{n} объектов {kind} из ответивших пространств имён",
      other: "{plural}: {n}, из ответивших пространств имён",
    },
    rowsPreviousScope: {
      one: "{n} объект {kind} из прежней области, пока читается новая",
      few: "{n} объекта {kind} из прежней области, пока читается новая",
      many: "{n} объектов {kind} из прежней области, пока читается новая",
      other: "{plural}: {n}, из прежней области, пока читается новая",
    },
    rowsBeforeDeadline: {
      one: "{n} объект {kind} из последнего прочитанного до конца списка",
      few: "{n} объекта {kind} из последнего прочитанного до конца списка",
      many: "{n} объектов {kind} из последнего прочитанного до конца списка",
      other: "{plural}: {n}, из последнего прочитанного до конца списка",
    },
    rowsSoFar: {
      one: "{n} объект {kind} из прочитанной части списка",
      few: "{n} объекта {kind} из прочитанной части списка",
      many: "{n} объектов {kind} из прочитанной части списка",
      other: "{plural}: {n}, из прочитанной части списка",
    },
    rowCountSoFar: {
      one: "{n} строка, из прочитанной части списка",
      few: "{n} строки, из прочитанной части списка",
      many: "{n} строк, из прочитанной части списка",
      other: "{n} строки, из прочитанной части списка",
    },
    rowCount: {
      one: "{n} строка",
      few: "{n} строки",
      many: "{n} строк",
      other: "{n} строки",
    },
    rowCountWhereAnswered: {
      one: "{n} строка, из ответивших пространств имён",
      few: "{n} строки, из ответивших пространств имён",
      many: "{n} строк, из ответивших пространств имён",
      other: "{n} строки, из ответивших пространств имён",
    },
    countedSoFar: "{counted}, из прочитанной части списка",
    countedWhereAnswered: "{counted}, из ответивших пространств имён",
    countedOfTotal: "{counted}, показано {shown}",
    longListTrim: {
      one: "{n} строка. Чтобы сократить список, сузьте область или поиск",
      few: "{n} строки. Чтобы сократить список, сузьте область или поиск",
      many: "{n} строк. Чтобы сократить список, сузьте область или поиск",
      other: "{n} строки. Чтобы сократить список, сузьте область или поиск",
    },
    shownOfTotal: "{shown} из {total}",
    ungroupedBy: "Без групп",
    ungroupedByTitle:
      "Пока список отсортирован по столбцу, строки ранжируются по всем группам сразу",
    listCutAt:
      "Прочитаны только последние {n}. Чтобы увидеть более старые, сузьте область или увеличьте лимит",
    limitWord: "лимит",
    capacityWord: "ёмкость",
    usageShareOf: "{percent}% от значения «{noun}»",
    usageRestarted: "перезапуск",
    usageNoSample: "Нет замера между {from} и {to}",
    usageGapCaption: "нет замеров",
    usageNoSampleSince: "Нет замера после {from}",
    usageNoSampleBefore: "Нет замера до {to}",
    usageNoSampleHere: "Здесь нет замера",
    usageNothingYet: "{label}: пока ничего не записано.",
    usageNow: "сейчас {value}",
    usagePeak: "пик {value}",
    peakAvgPercent: "пик {peak}% · среднее {avg}%",
    cordonedWord: "cordoned",
    usageAvg: "среднее {value}",
    usageAt: "в {clock}",
    usageNowWord: "сейчас",
    usagePeakWord: "пик",
    usageNotReporting: "нет показаний",
    requestWord: "request",
    usageLimitIs: "{noun} {value}",
    usageNoLimit: "{noun} не задан, масштаб по {value} потребления",
    usageNoneDeclaredLimit: "лимиты не объявлены",
    usageNoneDeclaredCapacity: "ёмкость не объявлена",
    usageAgainstDeclaredLimit: "относительно объявленных лимитов",
    usageAgainstDeclaredCapacity: "относительно объявленной ёмкости",
    usageReadingsWatched: {
      one: "{label}: {n} отсчёт под наблюдением",
      few: "{label}: {n} отсчёта под наблюдением",
      many: "{label}: {n} отсчётов под наблюдением",
      other: "{label}: {n} отсчёта под наблюдением",
    },
    usageReadingsRecorded: {
      one: "{label}: записан {n} отсчёт, и ни одного с остановки",
      few: "{label}: записано {n} отсчёта, и ни одного с остановки",
      many: "{label}: записано {n} отсчётов, и ни одного с остановки",
      other: "{label}: записано {n} отсчёта, и ни одного с остановки",
    },
    usageRestarts: {
      one: "{n} перезапуск",
      few: "{n} перезапуска",
      many: "{n} перезапусков",
      other: "{n} перезапуска",
    },
    envInline: "встроенное",
    envSecret: "секрет",
    envConfigMap: "configmap",
    envFieldRef: "fieldRef",
    envResourceRef: "resourceRef",
    envFromSecret: "секрет · envFrom",
    envFromConfigMap: "configmap · envFrom",
    envAllSources: "все источники",
    envFromWord: "envFrom",
    envKeyNotInObject: "ключа {key} нет в {object}",
    envObjectNotThere: "{object} не существует",
    envObjectHasKeys: "есть ключи: {keys}",
    envObjectHasNoKeys: "ключей нет совсем",
    envRefOptional: "необязательный, поэтому под запустится и без него",
    envObjectRefused:
      "нет доступа к {object}, поэтому неизвестно, есть ли там {key}",
    envObjectRefusedAll: "нет доступа к {object}, поэтому ключи неизвестны",
    envObjectUnread: "не удалось прочитать {object}: {error}",
    forwardRetrying: "{text}; новая попытка через {n} с",
    forwardGaveUp: {
      one: "Попытки прекращены после {n} попытки: {text}",
      few: "Попытки прекращены после {n} попыток: {text}",
      many: "Попытки прекращены после {n} попыток: {text}",
      other: "Попытки прекращены после {n} попытки: {text}",
    },
    forwardPodGone: "Pod {pod} удалён",
    forwardWaiting: "Pod {pod} удалён; ожидается готовый под от {kind} {name}",
    forwardStarting:
      "Pod {pod} создан заново и запускается; ожидается, пока он поднимется",
    forwardNoReplacement:
      "Pod {pod} удалён, а у {kind} {name} нет готового пода, на который можно переключиться",
    forwardSearchFailed: "Pod {pod} удалён, а найти другой не удалось: {text}",
    forwardMoved: "переключён сюда с {from}",
    forwardNoStream:
      "под принял соединение, но не открыл поток для этого порта",
    forwardListenerFailed:
      "локальный порт перестал принимать соединения: {text}",
    readyOfNodes: "{ready} {of}",
    helmRelease: "релиз Helm",
    crdEstablished: "Установлено",
    crdNotEstablished: "Не установлено",
    legacyEndpointsNote:
      "В этом кластере EndpointSlices не отдаются, поэтому ответил старый объект Endpoints. Он не отличает завершающийся адрес от мёртвого и обрывается на 1000.",
    podReadinessNote:
      "Ни EndpointSlices, ни объект Endpoints не ответили, поэтому это вывод, а не слова самого кластера: поды, попавшие под селектор, каждый со своим условием Ready.",
    legacyEndpointsShort:
      "Это объект, который управляющий слой пишет для совместимости. Он не умеет выражать «обслуживает» и «завершается» и обрывается на 1000 адресах. Но здесь ни один EndpointSlice не ответил, так что больше читать нечего.",
    nodeStoppedReportingAgo:
      "Узел {node} перестал отчитываться {age} назад. Это последний статус, который он прислал, а не текущее состояние пода.",
    nodeStoppedReporting:
      "Узел {node} перестал отчитываться. Это последний статус, который он прислал, а не текущее состояние пода.",
    allContainers: "все контейнеры",
    traefikAnotherEntryPoint: "другая точка входа",
    certSelfSigned: "самоподписанный: за него никто выше не поручился",
    certIssuedBy: "выпущен: {name}",
    certIssuerNotNamed: "издатель не указан",
    controllerUnread:
      "Установлен ли контроллер, неизвестно, потому что кластер отказал в списках, где его можно найти: {why}",
    controllerLookupFailed:
      "Установлен ли контроллер, неизвестно, потому что списки, где его можно найти, прочитать не удалось: {why}",
    controllerLookupDeadline:
      "Установлен ли контроллер, неизвестно: кластер не ответил на списки, где его можно найти, за {seconds} с.",
    argoNoWorkloads:
      "В этом кластере нет ничего с меткой {selector}, поэтому собственные рабочие нагрузки Argo найти не удалось. Его Applications по-прежнему читаются из API-сервера.",
    traefikNoController:
      "В этом кластере нет ничего с меткой {selector}, поэтому собственную конфигурацию прокси прочитать не удалось.",
    traefikManifestUnreadable:
      "Точки входа неизвестны, потому что его манифест прочитать не удалось: {why}",
    traefikNoArgs:
      "Он запущен без аргументов, поэтому его точки входа заданы в файле конфигурации, который приложение прочитать не может.",
    reachClusterDns:
      "Имя {host} умеет разрешать только сам кластер, а это приложение работает на вашей машине и спрашивает отсюда, а не изнутри кластера. Либо укажите адрес, доступный отсюда (имя из Ingress, адрес LoadBalancer), либо дайте приложению пробросить порт.",
    reachNoScheme: "У {host} нет схемы: допишите впереди http:// или https://.",
    connReasonAndShape: "{said}. {shape}",
    lokiHoldsNoneShort: "не хранит ничего из этого",
    lokiCouldNotTell: "определить не удалось",
    lokiHoldsPart: "хранит часть",
    lokiHoldsAll: "хранит этот кластер",
    connDidNotSayWhy: "он не сказал почему",
    connDidNotAnswer: "не ответил: {reason}",
    connAnsweredAgo: "ответил {age} назад",
    connKeeps: "хранит {retention}",
    connRanges: "диапазоны {ranges}",
    lokiPageLimit: {
      one: "до {n} строки на страницу",
      few: "до {n} строк на страницу",
      many: "до {n} строк на страницу",
      other: "до {n} строк на страницу",
    },
    promResolutionOf: "{range}: {resolution}",
    promBucketsAtScrape: "шаг {step}, как у сбора метрик",
    promBucketsMaxOver: "шаг {step}, максимум при разрешении {inner}",
    argoMissing: "отсутствует",
    argoFailedToApply: "применить не удалось",
    argoDegraded: "деградировал",
    argoProgressing: "в процессе",
    azureNoIdentityNamedPlain: "identity не указана",
    azureUserAssignedMsi: "назначаемая пользователем MSI",
    azureServicePrincipal: "сервисный принципал",
    azureServicePrincipalCert: "сервисный принципал (сертификат)",
    azureBinds: "привязывает {name}",
    azureToPodsLabelled: "к подам с меткой aadpodidbinding={selector}",
    azureNamesNeither: "не называет ни identity, ни селектор",
    azureAnyHostname: "любое имя хоста",
    argoSynced: "синхронизировано",
    argoNotCompared: "не сверялось",
    argoThisCluster: "этот кластер",
    argoNamespaceCount: {
      one: "{n} пространство имён",
      few: "{n} пространства имён",
      many: "{n} пространств имён",
      other: "{n} пространства имён",
    },
    relReadsFrom: "читает из",
    relUsedBy: "используется объектом",
    relWaitsFor: "ждёт",
    relManages: "управляет",
    relGovernedBy: "подчиняется",
    relIssuedBy: "выпущен",
    relIssuesInto: "выпускает в",
    relSyncsInto: "синхронизирует в",
    relUsesStore: "использует",
    relServing: "обслуживает",
    relMountedNotCovering: "смонтирован, но не покрывает",
    relControlledBy: "управляется",
    relOwnedBy: "принадлежит",
    govNotRead: "{kind}: не прочитано",
    govSeveralAutoscalers: {
      one: "{n} автомасштабировщик претендует на это",
      few: "{n} автомасштабировщика претендуют на это и отменяют друг друга",
      many: "{n} автомасштабировщиков претендуют на это и отменяют друг друга",
      other: "{n} автомасштабировщика претендуют на это и отменяют друг друга",
    },
    govWhatDrainRespects: "что учитывает освобождение узла",
    govWhoSetsIt: "кто его задаёт",
    nginxNoController:
      "В этом кластере нет ничего с меткой {selector}, поэтому собственную конфигурацию контроллера прочитать не удалось.",
    nginxManifestUnreadable:
      "Неизвестно, какой глобальный ConfigMap он использует, потому что его манифест прочитать не удалось: {why}",
    nginxNoConfigMapFlag:
      "Этот контроллер запущен без флага --configmap, поэтому глобального ConfigMap у него нет, и все настройки берутся из его собственных значений по умолчанию или из Ingress.",
    nginxConfigMapUnreadable:
      "Контроллер читает {where}, а здесь прочитать его не удалось: {why}",
    tlsFromVendor: "от {by}",
    tlsHostFrom: "{host}, от {by}",
    awsAcmNamed: "ACM {name}",
    awsAcmCertificate: "сертификат из ACM",
    awsAcmDiscovered: "сертификат, найденный в ACM",
    awsHttpOnly: "только HTTP-слушатель",
    traefikTlsNotServed:
      "Traefik берёт из spec.tls только сертификаты и отдаёт этот хост по обычному HTTP: маршрут идёт по TLS только с аннотацией router.tls или на TLS entry point.",
    traefikPickedCertificate: "сертификат, который выберет Traefik",
    azureCertOnGateway: "{name} на Application Gateway",
    azureSomeCertOnGateway: "сертификат на Application Gateway",
    istioMeshOnly: "только внутри меша",
    mapEntryPoint: "Точка входа",
    mapCanary: "канарейка",
    mapCanaryShare: "канарейка {n}%",
    mapOutsideMesh: "вне меша",
    traefikRouting: "Маршрутизация",
    traefikRouteNumber: {
      one: "Маршрут {n}",
      few: "Маршрут {n}",
      many: "Маршрут {n}",
      other: "Маршрут {n}",
    },
    traefikPriorityDefault: {
      one: "{n}: длина правила, значение Traefik по умолчанию",
      few: "{n}: длина правила, значение Traefik по умолчанию",
      many: "{n}: длина правила, значение Traefik по умолчанию",
      other: "{n}: длина правила, значение Traefik по умолчанию",
    },
    traefikRoute: "Маршрут",
    traefikEveryEntryPoint: "все точки входа, раз ни одна не названа",
    traefikH2c: "h2c: gRPC, а не то, чем ходит браузер",
    traefikNotRead: "не прочитано: {why}",
    traefikDefaultCertificate: "сертификат прокси по умолчанию",
    traefikNoTlsDeclared: "не объявлен, но его всё ещё может нести точка входа",
    traefikRuleEmpty: "правило пустое",
    traefikRuleNotPlain: "это не простой список условий",
    traefikRuleNegated:
      "оно с отрицанием, поэтому условие внутри не является требованием",
    traefikRuleUnreadable: "ни хост, ни путь в нём прочитать не удалось",
    traefikAnyPath: "любой путь",
    traefikPathExact: "{path} (точно)",
    hpaNoMetricsDetail:
      "{said} По самой нагрузке этого не видно: число реплик, условия и события выглядят ровно так же, как у здорового автомасштабировщика, а значение просто перестаёт меняться.",
    hpaAtCeilingDetail:
      "{said} Пока это так, оба числа реплик выглядят как здоровое устойчивое состояние, и больше ничто на этой странице этого не показывает: вырасти нагрузке позволит увеличение maxReplicas.",
    hpaMetricOverTarget: "{metric} {current} при цели {target}",
    hpaStuckDetail:
      "Сейчас он действовать не может ({why}), поэтому заданное вами число продержится, пока он не сможет. Тогда он без предупреждения вернёт счёт куда-то между {min} и {max}.",
    logFormatJson: "Структурированный JSON с разобранными полями",
    logFormatLogfmt: 'Пары ключ=значение (например, level=info msg="hello")',
    logFormatKlog: "Формат логов Kubernetes с префиксом уровня (I/W/E/F)",
    logFormatLogback: "Формат Java Logback со временем и уровнем",
    logFormatPlain: "Обычный текст без структуры",
    logFormatPlainName: "обычный текст",
    noTimestamp: "времени нет",
    awsPortNumber: "порт {port}",
    awsNoTargetGroup: "целевая группа не указана",
    gcpEveryPort: "любой порт",
    gcpPortNumber: "порт {port}",
    gcpNamedFor: "назначен на {scope}",
    gcpNoBackendConfig:
      "В этом пространстве имён нет BackendConfig с именем {name}, поэтому ничего не применяется.",
    azureGatewayDefaults: "настройки шлюза по умолчанию",
    agicSpeaks: "общается с подами по {protocol}",
    agicRewritesPath: "переписывает путь на {path}",
    agicSendsHost: "отправляет Host: {host}",
    agicProbes: "опрашивает {path}",
    agicAccepts: "принимает {codes}",
    agicCookieAffinity: "привязка по cookie",
    agicSslRedirect: "перенаправляет на HTTPS",
    agicPrivateIp: "на приватном IP",
    agicRewriteSet: "набор правил {name}",
    agicWaf: "WAF {name}",
    agicRequestTimeout: {
      one: "таймаут запроса {n} с",
      few: "таймаут запроса {n} с",
      many: "таймаут запроса {n} с",
      other: "таймаут запроса {n} с",
    },
    agicDraining: {
      one: "завершение соединений {n} с",
      few: "завершение соединений {n} с",
      many: "завершение соединений {n} с",
      other: "завершение соединений {n} с",
    },
    agicOutAfter: {
      one: "выводится после {n} неудачной проверки",
      few: "выводится после {n} неудачных проверок",
      many: "выводится после {n} неудачных проверок",
      other: "выводится после {n} неудачных проверок",
    },
    gcpRedirectsToHttps: "перенаправляет HTTP на HTTPS {code}",
    gcpSslPolicy: "SSL-политика {name}",
    gcpHealthCheck: "проверка здоровья {what}",
    gcpCdnWith: "CDN {what}",
    gkeFrontendConfigMissingWhy:
      "{ingress} ссылается на него, но в {namespace} его нет, поэтому ни перенаправление, ни SSL-политика не применяются",
    gkeCertificateMissingWhy:
      "{ingress} ссылается на него, но в {namespace} его нет, поэтому TLS для него никто не завершает",
    gkeBackendConfigMissingWhy:
      "{backend} ссылается на него, но в {namespace} его нет, поэтому бэкенд работает с настройками по умолчанию",
    gkeBackendConfigMissingWhyUnnamed:
      "Service ссылается на него, но в {namespace} его нет, поэтому бэкенд работает с настройками по умолчанию",
    gcpCdnOn: "CDN включён",
    gcpIapOn: "IAP включён",
    gcpCloudArmor: "Cloud Armor {name}",
    gcpAffinity: "привязка {how}",
    gcpAccessLogsOn: "журналы доступа включены",
    gcpAccessLogsAt: "журналы доступа на {percent}%",
    gcpSetsNothing: "ничего не задаёт",
    gcpTimeout: "таймаут {n} с",
    gcpDraining: "завершение соединений {n} с",
    gcpRequestHeaders: {
      one: "{n} заголовок запроса",
      few: "{n} заголовка запроса",
      many: "{n} заголовков запроса",
      other: "{n} заголовка запроса",
    },
    gcpResponseHeaders: {
      one: "{n} заголовок ответа",
      few: "{n} заголовка ответа",
      many: "{n} заголовков ответа",
      other: "{n} заголовка ответа",
    },
    istioAllWorkloads: "Все нагрузки",
    istioNoRules: "Правил нет",
    traefikAuthEnabled: "Аутентификация включена",
    traefikCustomHeaders: "Свои заголовки",
    istioRuleCount: {
      one: "{n} правило",
      few: "{n} правила",
      many: "{n} правил",
      other: "{n} правила",
    },
    forwardNoFreePort:
      "Все локальные порты с {from} по {to} уже заняты пробросом.",
    forwardNoPod:
      "За {where} нет ни одного готового пода, поэтому пробрасывать не к чему.",
    forwardServiceGone:
      "{where} больше нет в этом кластере, поэтому пробрасывать не к чему.",
    forwardNoKnownPort: {
      one: "{name} отдаёт {n} порт, и приложение его не узнаёт. Пробросьте его вручную и укажите адрес.",
      few: "{name} отдаёт {n} порта, и ни один из них приложение не узнаёт. Пробросьте вручную и укажите адрес.",
      many: "{name} отдаёт {n} портов, и ни один из них приложение не узнаёт. Пробросьте вручную и укажите адрес.",
      other:
        "{name} отдаёт {n} порта, и ни один из них приложение не узнаёт. Пробросьте вручную и укажите адрес.",
    },
    forwardByComponent: "его компонент «{part}»",
    forwardByLabel: "с меткой {label}",
    forwardByName: "назван в его честь",
    weekdaySunday: "воскресенье",
    weekdayMonday: "понедельник",
    weekdayTuesday: "вторник",
    weekdayWednesday: "среда",
    weekdayThursday: "четверг",
    weekdayFriday: "пятница",
    weekdaySaturday: "суббота",
    cronEveryMinute: "каждую минуту",
    cronHourlyAt: "каждый час в :{minute}",
    cronDailyAt: "ежедневно в {clock}",
    cronWeeklyAt: "каждое {day} в {clock}",
    cronWeekdaysAt: "по будням в {clock}",
    cronMonthlyAt: "ежемесячно {day}-го в {clock}",
    cronEveryMinutes: {
      one: "каждую {n} минуту",
      few: "каждые {n} минуты",
      many: "каждые {n} минут",
      other: "каждые {n} минуты",
    },
    cronEveryHours: {
      one: "каждый {n} час, в :{minute}",
      few: "каждые {n} часа, в :{minute}",
      many: "каждые {n} часов, в :{minute}",
      other: "каждые {n} часа, в :{minute}",
    },
    podsShareCause: {
      one: "{pods} из {n} пода:",
      few: "{pods} из {n} подов:",
      many: "{pods} из {n} подов:",
      other: "{pods} из {n} пода:",
    },
    podsTroubled: {
      one: "{reason}: {n} его под",
      few: "{reason}: {n} его пода",
      many: "{reason}: {n} его подов",
      other: "{reason}: {n} его пода",
    },
    problemRestarts: {
      one: "{n} перезапуск с момента создания",
      few: "{n} перезапуска с момента создания",
      many: "{n} перезапусков с момента создания",
      other: "{n} перезапуска с момента создания",
    },
    problemReplicasReady: {
      one: "готово {ready} из {n} реплики",
      few: "готово {ready} из {n} реплик",
      many: "готово {ready} из {n} реплик",
      other: "готово {ready} из {n} реплик",
    },
    problemUnschedulable: "помечен неназначаемым: новые поды сюда не попадут",
    certNoSecret: "в этом пространстве имён нет Secret с таким именем",
    certSecretUnreadable: "Secret не удалось прочитать: {said}",
    certNoTlsCrt: "в этом Secret нет tls.crt, а значит нет и сертификата",
    certNoPem: "в tls.crt нет PEM-сертификата",
    certUnparseable:
      "tls.crt не является сертификатом, который приложение умеет читать: {said}",
    certCrossNamespace: "из другого пространства имён, нужен ReferenceGrant",
    withheldPrivateKey:
      "закрытый ключ, а такие ключи приложение никогда не показывает",
    withheldDeclared:
      "тип {type} объявляет это значение закрытым ключом, а такие ключи приложение никогда не показывает",
    withheldKeyName:
      "судя по имени, это закрытый ключ, а такие ключи приложение никогда не показывает",
    withheldHelmRelease:
      "релиз Helm, часть которого приложение скрывает: на странице релиза в разделе Helm показано остальное и сказано, что скрыто",
    withheldInRecord: "скрыто приложением: {keys}",
    unreadUnanswered:
      "приложение спросило {version}, а кластер не ответил ({said}), поэтому нельзя сказать, есть ли он здесь",
    unreadNamespaceOnly:
      "кластер отказал в списке по всем пространствам имён ({said}), поэтому прочитано только {namespace}, а в другом пространстве имён он ещё может быть",
    unreadNodeClaims:
      "приложение не читает заявки подов этого узла, поэтому не может сказать, какие тома придётся отцепить, прежде чем эти поды поедут в другое место",
    unreadVolumeMounts:
      "приложение не читает, кто монтирует заявку этого тома, поэтому не может сказать, пишет ли в него ещё кто-нибудь",
    unreadPoliciesOnTheirTab:
      "вкладка «Связи» не читает политики, которые выбирают этот под; их читает вкладка NetworkPolicies",
    unreadPoliciesOnPodTabs:
      "вкладка «Связи» не читает политики, которые выбирают эти поды; их читает вкладка NetworkPolicies каждого пода",
    connNoAddress: "адрес не задан",
    stepAttempt: "попытка {revision}",
    stepChallengeOn: "{kind} для {domain}",
    stalledNotRequested: "сертификат ещё никто не запросил",
    stalledRequestNotIssued: "по запросу сертификат так и не выпущен",
    stalledChallengePending: "проверка {kind} для {domain} не завершилась",
    stalledOrderNotCompleted: "заказ ACME не завершился",
    verbatimLine: "{said}",
    gcpStatusOnDomain: "{status} на {domain}",
    awsIngressClassParams: {
      one: "{n} IngressClassParams",
      few: "{n} IngressClassParams",
      many: "{n} IngressClassParams",
      other: "{n} IngressClassParams",
    },
    awsBindingsUnapplied: {
      one: "{n} привязка, которую контроллер не смог применить",
      few: "{n} привязки, которые контроллер не смог применить",
      many: "{n} привязок, которые контроллер не смог применить",
      other: "{n} привязки, которые контроллер не смог применить",
    },
    azureBindings: {
      one: "{n} привязка",
      few: "{n} привязки",
      many: "{n} привязок",
      other: "{n} привязки",
    },
    azureIdentities: {
      one: "{n} AzureIdentity",
      few: "{n} AzureIdentity",
      many: "{n} AzureIdentity",
      other: "{n} AzureIdentity",
    },
    azureProhibited: {
      one: "{n} запрещённая цель",
      few: "{n} запрещённые цели",
      many: "{n} запрещённых целей",
      other: "{n} запрещённые цели",
    },
    azureNoIdentityNamed: {
      one: "нет AzureIdentity с именем {name}",
      few: "нет AzureIdentity с именем {name}",
      many: "нет AzureIdentity с именем {name}",
      other: "нет AzureIdentity с именем {name}",
    },
    azureDanglingBindings: {
      one: "{n} привязка ссылается на несуществующую identity",
      few: "{n} привязки ссылаются на несуществующую identity",
      many: "{n} привязок ссылаются на несуществующую identity",
      other: "{n} привязки ссылаются на несуществующую identity",
    },
    gcpCertificatesFailed: {
      one: "{n} сертификат не выпущен",
      few: "{n} сертификата не выпущены",
      many: "{n} сертификатов не выпущены",
      other: "{n} сертификата не выпущены",
    },
    gcpNotServingYet: {
      one: "{n} ещё не обслуживает",
      few: "{n} ещё не обслуживают",
      many: "{n} ещё не обслуживают",
      other: "{n} ещё не обслуживают",
    },
    factOneExpiring: "1 {what}",
    factCertificates: {
      one: "{n} сертификат",
      few: "{n} сертификата",
      many: "{n} сертификатов",
      other: "{n} сертификата",
    },
    factRenewalsOverdue: {
      one: "{n} продление просрочено",
      few: "{n} продления просрочены",
      many: "{n} продлений просрочены",
      other: "{n} продления просрочены",
    },
    factExpiringSoonest: {
      one: "{n} истекает, ближайший через {span}",
      few: "{n} истекают, ближайший через {span}",
      many: "{n} истекают, ближайший через {span}",
      other: "{n} истекают, ближайший через {span}",
    },
    factRenewalsFailing: {
      one: "{n} продление не проходит",
      few: "{n} продления не проходят",
      many: "{n} продлений не проходят",
      other: "{n} продления не проходят",
    },
    factNeverIssued: {
      one: "{n} сертификат ни разу не выпущен",
      few: "{n} сертификата ни разу не выпущены",
      many: "{n} сертификатов ни разу не выпущены",
      other: "{n} сертификата ни разу не выпущены",
    },
    factCertificatesNoStatus: {
      one: "{n} сертификат пока без статуса",
      few: "{n} сертификата пока без статуса",
      many: "{n} сертификатов пока без статуса",
      other: "{n} сертификата пока без статуса",
    },
    certOverdueBy: "просрочено на {span}",
    certNeverIssuedShort: "ни разу не выпущен",
    certRenewalFailing: "продление не проходит",
    certRenewing: "обновляется",
    certIssued: "выпущен",
    certNoExpiryDate: "дату окончания прочитать не удалось",
    certExpiredToday: "истёк сегодня",
    expiredWord: "Истёк",
    cipherSuitesDefault: "По умолчанию",
    certExpiresIn: "истекает через {span}",
    certValidFor: "действителен ещё {span}",
    certRenewsIn: "обновится через {span}",
    certRenewalOverdue: "продление просрочено: истекает через {span}",
    certNotValidYet: {
      one: "вступит в силу через {n} день",
      few: "вступит в силу через {n} дня",
      many: "вступит в силу через {n} дней",
      other: "вступит в силу через {n} дня",
    },
    certExpiredAgo: {
      one: "истёк {n} день назад",
      few: "истёк {n} дня назад",
      many: "истёк {n} дней назад",
      other: "истёк {n} дня назад",
    },
    spanDays: {
      one: "{n} день",
      few: "{n} дня",
      many: "{n} дней",
      other: "{n} дня",
    },
    spanHours: {
      one: "{n} час",
      few: "{n} часа",
      many: "{n} часов",
      other: "{n} часа",
    },
    spanMinutes: {
      one: "{n} минута",
      few: "{n} минуты",
      many: "{n} минут",
      other: "{n} минуты",
    },
    spanAnd: "{larger} {smaller}",
    spanMinutesInSentence: {
      one: "{n} минуту",
      few: "{n} минуты",
      many: "{n} минут",
      other: "{n} минуты",
    },
    factUpgrading: {
      one: "{n} кластер обновляется",
      few: "{n} кластера обновляются",
      many: "{n} кластеров обновляются",
      other: "{n} кластера обновляются",
    },
    factShowThem: "Показать",
    factClustersInTrouble: {
      one: "{n} кластер в беде",
      few: "{n} кластера в беде",
      many: "{n} кластеров в беде",
      other: "{n} кластера в беде",
    },
    factArchivingFailing: {
      one: "архивация WAL не удаётся на {n} кластере",
      few: "архивация WAL не удаётся на {n} кластерах",
      many: "архивация WAL не удаётся на {n} кластерах",
      other: "архивация WAL не удаётся на {n} кластерах",
    },
    factShowIt: "Показать",
    factNoIngressClass: "не заявляет ни одного IngressClass",
    factNotReady: "не готов",
    factRenewalOverdue: "1 продление просрочено",
    kindCount: {
      one: "{n} {kind}",
      few: "{n} {kind}",
      many: "{n} {kind}",
      other: "{n} {kind}",
    },
    factReconcilers: {
      one: "{n} сверщик",
      few: "{n} сверщика",
      many: "{n} сверщиков",
      other: "{n} сверщика",
    },
    factReconcilersRead: {
      one: "прочитан {n} сверщик",
      few: "прочитано {n} сверщика",
      many: "прочитано {n} сверщиков",
      other: "прочитано {n} сверщика",
    },
    factKindsUnread: {
      one: "{n} вид перечислить не удалось",
      few: "{n} вида перечислить не удалось",
      many: "{n} видов перечислить не удалось",
      other: "{n} вида перечислить не удалось",
    },
    factNotReconciled: {
      one: "{n} не сверен",
      few: "{n} не сверены",
      many: "{n} не сверены",
      other: "{n} не сверены",
    },
    factSuspendedCount: {
      one: "{n} приостановлен",
      few: "{n} приостановлены",
      many: "{n} приостановлены",
      other: "{n} приостановлены",
    },
    factSourceNotFetching: {
      one: "{n} источник не загружается",
      few: "{n} источника не загружаются",
      many: "{n} источников не загружаются",
      other: "{n} источника не загружаются",
    },
    factHosts: {
      one: "{n} хост",
      few: "{n} хоста",
      many: "{n} хостов",
      other: "{n} хоста",
    },
    factMiddlewares: {
      one: "{n} middleware",
      few: "{n} middleware",
      many: "{n} middleware",
      other: "{n} middleware",
    },
    factServesClasses: {
      one: "обслуживает класс {names}",
      few: "обслуживает классы {names}",
      many: "обслуживает классы {names}",
      other: "обслуживает классы {names}",
    },
    factFailingToSync: {
      one: "{n} не синхронизируется",
      few: "{n} не синхронизируются",
      many: "{n} не синхронизируются",
      other: "{n} не синхронизируются",
    },
    factDriftedUnfixed: {
      one: "{n} рассинхронизирован, и это никто не чинит",
      few: "{n} рассинхронизированы, и это никто не чинит",
      many: "{n} рассинхронизированы, и это никто не чинит",
      other: "{n} рассинхронизированы, и это никто не чинит",
    },
    factNotCompared: {
      one: "{n} Argo не сравнивал",
      few: "{n} Argo не сравнивал",
      many: "{n} Argo не сравнивал",
      other: "{n} Argo не сравнивал",
    },
    factHostsNoGateway: {
      one: "{n} хост, который не обслуживается ни одним Gateway",
      few: "{n} хоста, которые не обслуживаются ни одним Gateway",
      many: "{n} хостов, которые не обслуживаются ни одним Gateway",
      other: "{n} хоста, которые не обслуживаются ни одним Gateway",
    },
    factHostsRouted: {
      one: "{n} хост маршрутизируется",
      few: "{n} хоста маршрутизируются",
      many: "{n} хостов маршрутизируются",
      other: "{n} хоста маршрутизируются",
    },
    factCiliumPolicies: {
      one: "{n} сетевая политика",
      few: "{n} сетевые политики",
      many: "{n} сетевых политик",
      other: "{n} сетевой политики",
    },
    factCiliumClusterwide: {
      one: "{n} общекластерная",
      few: "{n} общекластерные",
      many: "{n} общекластерных",
      other: "{n} общекластерной",
    },
    factCiliumRejected: {
      one: "{n} политику Cilium отверг, и она ничего не применяет",
      few: "{n} политики Cilium отверг, и они ничего не применяют",
      many: "{n} политик Cilium отверг, и они ничего не применяют",
      other: "{n} политики Cilium отверг, и они ничего не применяют",
    },
    factCiliumUnanswered: {
      one: "про {n} политику агент ещё не ответил",
      few: "про {n} политики агент ещё не ответил",
      many: "про {n} политик агент ещё не ответил",
      other: "про {n} политики агент ещё не ответил",
    },
    istioOrJoin: " или ",
    istioAndMoreBelow: "{said}, и ещё ниже",
    istioAndJoin: ", и ",
    istioEveryRequest: "любой запрос",
    istioShownBelow: "показано ниже как есть",
    istioHeaderTerm: "заголовок {header} {how} {what}",
    istioPortTerm: "запрос пришёл на порт {port}",
    istioSchemeTerm: "схема {how} {what}",
    istioMethodTerm: "метод {how} {what}",
    istioHostTerm: "заголовок Host {how} {what}",
    istioPathTerm: "путь {how} {what}",
    istioIgnoreUriCase:
      "в нём задан ignoreUriCase, а он меняет смысл каждого условия по пути",
    istioUnreadableMatch:
      "это блок match, который приложение прочитать не умеет",
    istioStartsWith: "начинается с",
    istioIsExactly: "в точности равен",
    notReadyEndpoints: {
      one: "{n} не готов",
      few: "{n} не готовы",
      many: "{n} не готовы",
      other: "{n} не готовы",
    },
    drainingCount: {
      one: "{n} завершается",
      few: "{n} завершаются",
      many: "{n} завершаются",
      other: "{n} завершаются",
    },
    publishedCount: {
      one: "{n} адрес опубликован",
      few: "{n} адреса опубликованы",
      many: "{n} адресов опубликовано",
      other: "{n} адреса опубликовано",
    },
    stillTakingTraffic: ", всё ещё принимает трафик",
    noneOfItsPodsPublished: "ни один его под не опубликован",
    sendsThisPodNothing: "{service} не отправляет этому поду трафик",
    offPortNamed: {
      one: "{names} не получает трафик: в срезе, где нет порта",
      few: "{names} не получают трафик: в срезах, где нет порта",
      many: "{names} не получают трафик: в срезах, где нет порта",
      other: "{names} не получают трафик: в срезах, где нет порта",
    },
    acrossTheService: "по всему Service: {counts}",
    delUnconfirmedMark: "{vendor} · {claim} · не подтверждено",
    delThroughMark: "через {kind} {name}",
    delThroughRemade:
      "Этот объект создаёт {kind} {name} и создаст снова, если его удалить.",
    delEditWhatApplies:
      "Чтобы изменить насовсем, поменяйте то, что применяет {name}.",
    delEditManifests: "Чтобы изменить насовсем, правьте манифесты в {path}.",
    argoOutOfSync: "рассинхронизирован",
    argoNotComparing: "не сверяется",
    argoSyncFailing: "синхронизация не проходит",
    argoCannotCompare:
      "{name} не может сверяться со своим репозиторием, поэтому ничего не применяется, и правка здесь продержится, пока кто-нибудь это не починит. Тогда её отменят.",
    argoSelfHeals:
      "Argo самовосстанавливает это приложение: сделанная здесь правка будет отменена при следующей сверке, примерно через пять минут.",
    argoSelfHealsThrough:
      "Argo самовосстанавливает Application, который доставляет {kind} {name}: правка отсюда будет возвращена при следующем сравнении, примерно в течение пяти минут.",
    argoAutoSyncNoHeal:
      "Автосинхронизация включена, а самовосстановление нет, поэтому правка здесь останется до следующего коммита, затрагивающего этот объект.",
    argoNoAutoSync:
      "Автосинхронизация выключена, поэтому правка здесь останется, пока кто-нибудь не синхронизирует приложение.",
    fluxSuspendedWord: "приостановлен",
    fluxNotReconcilingWord: "не сверяется",
    fluxKustSuspended:
      "{name} приостановлен, поэтому ничего не применяется, и правка здесь продержится, пока его не возобновят. Тогда её отменят.",
    fluxKustStopped:
      "{name} не сверяется, поэтому правка здесь продержится, пока он не заработает снова. Тогда её отменят.",
    fluxKustReapplies:
      "{name} переприменяет свои манифесты каждые {interval}, поэтому правка здесь будет отменена на следующем проходе.",
    fluxRelSuspended:
      "{name} приостановлен, поэтому правка здесь останется, пока его не возобновят.",
    fluxRelStopped:
      "{name} не обновляет релиз, поэтому правка здесь останется, пока он не заработает снова.",
    fluxRelUpgrades:
      "{name} обновляет релиз по своему расписанию, и ручная правка будет заменена значением из самого чарта.",
    promCpuHistory: "загрузку CPU за окно длиннее, чем открыто это приложение",
    promMemoryHistory: "историю памяти",
    promVolumeFullness: "насколько том на самом деле заполнен",
    promNetworkBytes: "байты, входящие в нагрузку и выходящие из неё",
    promFromCadvisor: "cAdvisor, через kubelet",
    promFromKubelet: "kubelet",
    promDeclaredHistory:
      "requests и limits, какими они были на протяжении окна",
    promFromKsm: "kube-state-metrics",
    promNoNodesListed:
      "Узлы этого кластера перечислить не удалось, поэтому знания Prometheus сравнивать не с чем.",
    promNoNodeLabel:
      "Ни в одной метрике здесь нет имени узла: нет ни kube_node_info, ни метки node у cAdvisor. Поэтому отсюда не установить, за каким кластером следит этот Prometheus. Семейства метрик ниже всё равно прочитаны, и они служат более надёжным свидетельством.",
    promCouldNotTell: "определить не удалось",
    promNoNodesToCompare: "сравнивать не с чем",
    promAnotherCluster: "следит за другим кластером",
    promPartOfIt: "следит за его частью",
    promMoreThanThis: "следит не только за этим",
    promThisCluster: "следит за этим кластером",
    epKeptForCompat:
      "{addresses} {from} Этот объект оставлен для совместимости.",
    epListsOf:
      "Этот объект перечисляет не все адреса: {listed} из {real}. {from} {why}",
    epDisagree:
      "Адресов в этом объекте: {listed}, а в EndpointSlice: {real}. {from} Такое расхождение бывает недолго, пока контроллеры догоняют друг друга.",
    epReady: "готов",
    epReadyTerminating: "готов, завершается",
    epServingTerminating: "обслуживает, завершается",
    epServingNotReady: "обслуживает, не готов",
    epTerminating: "завершается",
    epNotReady: "не готов",
    epFromLegacy: "из устаревшего объекта Endpoints",
    epDeducedFromPods: "выведено из готовности подов",
    epLegacyAnswered:
      "Этот кластер не отдал ни одного EndpointSlice, ответил устаревший объект Endpoints. Он не отличает завершающийся адрес от отсутствующего.",
    epDeduction:
      "Не ответили ни EndpointSlices, ни объект Endpoints, поэтому это вывод, а не ответ самого кластера.",
    epZoneReach: "клиент в {zone} достаёт до {n} из {total}",
    epHintsOn:
      "Подсказки включены, поэтому трафик остаётся в зоне клиента: {reach}.",
    epInSliceNoPort: "в срезе, где нет порта",
    epInNoSlice: "ни в одном срезе",
    epReadyAnd: "Готов, и {where}",
    epNotReadyNeverPublished:
      "{state}: под, который не Ready, никогда не публикуется",
    epNotReadyWord: "Не готов",
    epTargetPort: "targetPort: {name}",
    epLegacyCompat:
      "Это объект, который управляющий слой пишет для совместимости. Он не умеет выражать serving или terminating, поэтому завершающийся адрес в нём просто отсутствует.",
    epOverCapacity:
      "Управляющий слой обрезает этот объект на 1000 и пометил его аннотацией endpoints.kubernetes.io/over-capacity.",
    epCannotExpress:
      "Он не умеет выражать serving или terminating, поэтому завершающийся адрес в нём просто отсутствует.",
    delLabelledNotListed:
      "Помечен как доставленный через {claim}, который его не перечисляет",
    delLabelledNoOwner:
      "Помечен как доставленный через {claim}, но {kind} с таким именем не существует",
    delLabelClaimDetail:
      "Метку может написать кто угодно, это лишь заявление, а у названного в ней {kind} этого объекта в описи нет.",
    delNothingApplyingDetail:
      "Здесь этот объект никто не применяет. Удалённый без очистки {kind} или убранный из git манифест оставляют метку после себя.",
    delTwoDeliver: "Этот объект доставляют сразу двое: {vendors}",
    delTwoDeliverDetail:
      "Каждый из {names} перечисляет его и применяет заново, поэтому побеждает тот, кто сверился последним, а другой отменяет это на следующем проходе.",
    delSince: "; {name} применил его {ago} назад",
    delDrifted: "Живое отличается от git{since}",
    delDriftedDetail:
      "{vendor} говорит, что объект больше не совпадает с тем, что было применено. {note}",
    delStopped: "Прямо сейчас этот объект никто не применяет",
    delStoppedDetail: "{name} перестал согласовывать.",
    delFromGit: "Доставляется из git: правка, сделанная здесь, не удержится",
    delNotDelivered: "не доставляется",
    delLabelledNotListedShort: "помечен, но не перечислен",
    delTwoControllers: "два контроллера",
    delOutOfSyncAge: "рассинхронизирован · {ago}",
    delOutOfSync: "рассинхронизирован",
    delScaleAnyway: "Всё равно масштабировать",
    delCheckingOthers: "Проверяем остальные контроллеры доставки…",
    delOtherChecksFailed:
      "Не удалось проверить остальные контроллеры доставки.",
    delCheckingWrite:
      "Проверяем, не отменит ли контроллер доставки это изменение…",
    delCouldNotCheckWrite:
      "Контроллер доставки может отменить изменение. Проверка не удалась.",
    delMayUndo: "Контроллер доставки может отменить изменение",
    delVendorWillUndo: "{verb}: {vendor} это отменит",
    delVendorWillUndoDetail: "{vendor} это отменит.",
    delApplyUnlisted:
      "В метке {vendor} указан {kind} {claim}, который не перечисляет этот объект в своей описи. Изменение сохранится. Правка в его репозитории не обновит этот объект.",
    delApplyMissingOwner:
      "В метке {vendor} указан {kind} {claim}, но такой {kind} не найден. Изменение сохранится. Метка не указывает на репозиторий, где можно внести правку.",
    delApplyLabelNotHonoured:
      "Применить: метка доставки этого объекта не действует",
    delApplyLabelDetail:
      "Этот объект никто не применяет, что бы ни говорила его метка.",
    rolloutStalled:
      "Развёртывание застряло: контроллер перестал ждать новые поды",
    rolloutStalledServing: {
      one: "Развёртывание застряло: новые поды не поднялись, обслуживает {n} старый под",
      few: "Развёртывание застряло: новые поды не поднялись, обслуживают {n} старых пода",
      many: "Развёртывание застряло: новые поды не поднялись, обслуживают {n} старых подов",
      other:
        "Развёртывание застряло: новые поды не поднялись, обслуживают {n} старого пода",
    },
    rolloutUnavailable: "Недоступно: поднято слишком мало подов",
    rolloutUnavailableReason: "Недоступно ({reason})",
    rolloutPaused:
      "Развёртывание приостановлено: изменения шаблона ждут, пока его не возобновят",
    rolloutUnobserved:
      "Контроллер ещё не прочитал последнее изменение, поэтому счётчики относятся к предыдущему",
    lastRunCause: "В последнем запуске, {run},",
    rowCauseReading: "читаю его поды",
    rowCauseUnread: "поды не прочитаны, причина неизвестна",
    podReplaced:
      "Уже заменён: {owner} запустил вместо него другой под. Кластер хранит этот как запись, пока его не удалят.",
    controllerSaid: "Сообщение контроллера: {said}",
    rolloutMoving: {
      one: "Идёт развёртывание: {updated} из {n} пода на новом шаблоне",
      few: "Идёт развёртывание: {updated} из {n} подов на новом шаблоне",
      many: "Идёт развёртывание: {updated} из {n} подов на новом шаблоне",
      other: "Идёт развёртывание: {updated} из {n} пода на новом шаблоне",
    },
    rolloutComingUp: {
      one: "Поды поднимаются: из {n} пода доступно {available}",
      few: "Поды поднимаются: из {n} подов доступно {available}",
      many: "Поды поднимаются: из {n} подов доступно {available}",
      other: "Поды поднимаются: из {n} пода доступно {available}",
    },
    rolloutScalingDown: {
      one: "Лишние поды удаляются: сейчас их {current}, нужен {n}",
      few: "Лишние поды удаляются: сейчас их {current}, нужно {n}",
      many: "Лишние поды удаляются: сейчас их {current}, нужно {n}",
      other: "Лишние поды удаляются: сейчас их {current}, нужно {n}",
    },
    rolloutShort: {
      one: "Развёртывание завершено, но из {n} пода доступно только {available}",
      few: "Развёртывание завершено, но из {n} подов доступно только {available}",
      many: "Развёртывание завершено, но из {n} подов доступно только {available}",
      other:
        "Развёртывание завершено, но из {n} пода доступно только {available}",
    },
    rolloutPodsUnread:
      "{word} только по счётчикам контроллера: поды прочитать не удалось, поэтому неизвестно, запускаются ли они ещё",
    rolloutPodsUnreadShort: "поды не прочитаны",
    jobEventsUnreadShort: "события не прочитаны",
    upBetweenCrashes: "запущен между падениями",
    exitUnreported: "о последнем завершении не сообщено",
    hpaPinnedAt: "закреплено на {n}",
    hpaRange: {
      one: "от {min} до {n} реплики",
      few: "от {min} до {n} реплик",
      many: "от {min} до {n} реплик",
      other: "от {min} до {n} реплик",
    },
    hpaCannotReach: "{name} не достаёт до того, что масштабирует",
    hpaCannotReachDetail:
      "Автомасштабировщик называет {kind} {target} и не может прочитать его масштаб, поэтому ничего не масштабирует.",
    hpaStandingBy: "{name} ждёт, пока это сведено к нулю",
    hpaStandingByDetail:
      "Автомасштабировщик не поднимает нагрузку с нуля. Задайте число реплик вручную, и дальше он подхватит.",
    hpaNoMetrics: "{name} этого не масштабирует: он не может прочитать метрики",
    hpaNoMetricsDefault: "Источник метрик не ответил.",
    hpaAtFloor: "{name} держит это на своём минимуме {min}",
    hpaAtFloorDetail:
      "Метрики говорят, что хватило бы меньшего числа реплик; их держит minReplicas.",
    hpaAtCeiling: "{name} хочет больше реплик, чем {max}, а это его потолок",
    hpaAtCeilingDefault: "Желаемое число реплик выше maxReplicas.",
    hpaAtRate:
      "{name} меняет число реплик так быстро, как позволяет его скорость масштабирования",
    hpaAtRateDefault:
      "Нужное число реплик дальше, чем один шаг его скорости масштабирования.",
    hpaRunning: "работает {n}",
    hpaWanted: "хочет {n}",
    hpaWantedNotComputing:
      "хочет {n}, но сейчас не вычисляет: ScalingActive False",
    hpaDesiredNotComputing: "{n}, но сейчас не вычисляет: ScalingActive False",
    columnsYielded: "Не поместились: {columns}",
    columnsYieldedHint:
      "Не поместились: {columns}. Чтобы увидеть эти столбцы, расширьте окно или закройте панель рядом со списком. Поиск по ним работает и так.",
    columnsYieldedHintNoPanel:
      "Не поместились: {columns}. Чтобы увидеть эти столбцы, расширьте окно. Поиск по ним работает и так.",
    hpaScaleUnread:
      "Автомасштабировщик не удалось прочитать, поэтому неизвестно, что он масштабирует.",
    hpaNamesNoTarget:
      "Этот автомасштабировщик не называет, что масштабировать.",
    hpaLastScaled: "последнее масштабирование {ago} назад",
    podEndedAgo: "завершился {ago} назад",
    pdbAtLeast: "минимум {n} доступно",
    pdbAtMost: "максимум {n} недоступно",
    pdbNoRule: "правило не задано",
    pdbNoDisruption: "прерывания запрещены",
    pdbRoom: "{allowed} · здоровых {healthy} из {selected} выбранных",
    pdbCannotAllow:
      "{name} не может допустить ни одного прерывания: требует здоровых {required} из {selected} выбранных",
    pdbCannotAllowDetail:
      "Даже когда все поды здоровы, запаса нет: каждое вытеснение отклоняется, и освобождение узла (kubectl drain), задевающее эту нагрузку, не завершится. Уменьшите требование или запустите больше реплик, чем оно требует.",
    pdbBelowFloor:
      "{name} ниже собственного минимума: здоровых {healthy}, нужно {required}",
    pdbBelowFloorDetail:
      "Вытеснение пода здесь отклоняется и будет отклоняться, пока не вернутся недостающие реплики. Освобождение узла (kubectl drain), задевающее эту нагрузку, не завершится.",
    pdbExactlyMet: "{name} сейчас не допускает прерываний",
    pdbExactlyMetDetail:
      "Бюджет соблюдён в точности: здоровых {healthy} при минимуме {required}. Освобождение узла (kubectl drain), задевающее эту нагрузку, будет ждать.",
    hpaSeveralTitle: {
      one: "{n} автомасштабировщик",
      few: "{n} автомасштабировщика",
      many: "{n} автомасштабировщиков",
      other: "{n} автомасштабировщика",
    },
    hpaSeveralHead: {
      one: "Эту нагрузку заявляет {n} автомасштабировщик.",
      few: "Эту нагрузку заявляют {n} автомасштабировщика.",
      many: "Эту нагрузку заявляют {n} автомасштабировщиков.",
      other: "Эту нагрузку заявляют {n} автомасштабировщика.",
    },
    hpaSeveralDetail:
      "Каждый из {names} ставит spec.replicas по своим показаниям и на следующем проходе отменяет другого. Ничто из заданного здесь не устоит.",
    hpaCannotActNow: "он сейчас не может действовать",
    hpaOwnsStuckHead:
      "Автоскейлер {name} владеет этим числом реплик и застрял.",
    hpaOwnsStuckDetail:
      "Прямо сейчас он действовать не может ({why}), поэтому заданное вами число устоит, но как только он сможет, он заберёт счёт обратно.",
    hpaWillRevertHead: "Автоскейлер {name} вернёт это число обратно.",
    hpaWillRevertDetail:
      "Он держит это между {min} и {max} и перечитывает метрики примерно раз в пятнадцать секунд.",
    hpaAutoscalerNamed: "Автомасштабировщик {name}",
    replicasMoveUnchecked:
      "Не удалось проверить, изменит ли это применение число реплик: кластер не показал, что хранит сейчас.",
    hpaUnreadHead: "Автомасштабировщик может вернуть это число обратно.",
    docNoReplicaCount: "в документе нет числа реплик",
    cannotTell: "определить нельзя",
    shellFinished: "завершился, подключаться не к чему",
    shellExited: "вышел с кодом {code}, подключаться не к чему",
    shellNotStarted: "ещё не запускался",
    shellBetweenRestarts: "не работает между перезапусками",
    shellNotRunningWhy: "не работает · {reason}",
    shellNotRunning: "не работает",
    shellStateUnknown: "состояние неизвестно, подключаться не к чему",
    logsPrintedBeforeExit:
      "То, что он напечатал перед выходом, есть во вкладке Logs.",
    logsAttempts: "{attempts}{when}.",
    failedRunInLogs: "То, что напечатал упавший запуск, есть во вкладке Logs.",
    shellAnswerInFailedRun:
      "То, что сказала бы оболочка, есть в логе упавшего запуска.",
    failedRunLogAsking: "Спрашиваем у узла лог этого запуска.",
    failedRunLogEmpty: "Этот запуск ничего не напечатал.",
    failedRunLogGone: "Лога этого запуска на узле больше нет.",
    failedRunLogUnread: "Не удалось спросить у узла лог этого запуска.",
    logsFinished: "Завершился{took}{when}.",
    finishedLogComplete: "Его лог полный.",
    finishedLogAsking: "Спрашиваем у узла его лог.",
    finishedLogEmpty: "Он ничего не напечатал.",
    finishedLogGone: "Его лога на узле больше нет.",
    finishedLogUnread: "Не удалось спросить у узла его лог.",
    logsTook: " за {took}",
    logsWhen: ", {when}",
    logsLastWhen: ", последняя {when}",
    logsNoneInitUnfinished: "Логов пока нет: init не завершился.",
    logsNoneNotStarted: "Логов пока нет: он ещё не запускался.",
    logsNeverRanBlocked: "Не запускался: последовательность ещё на {on}.",
    logsNeverRan: "Не запускался.",
    logsNeverRanPodFailedOn:
      "Не запускался и уже не запустится: под остановился на {on}.",
    logsNeverRanPodFailed:
      "Не запускался и уже не запустится: под завершился с ошибкой.",
    logsSidecarRunning:
      "Запущен во время init и не завершается; последовательность пошла дальше, как только он был готов.",
    groupInitCaption:
      "выполняются по порядку до старта пода, каждый ждёт предыдущего",
    groupSidecarCaption: "запущены во время init и работают до сих пор",
    groupAppBlocked: "не запускались: под ещё в init",
    groupAppFailedInInit:
      "не запускались и уже не запустятся: под остановился в init",
    groupAppCaption: "работают вместе всю жизнь пода",
    groupInitCaptionEach:
      "выполняются по порядку до старта каждого пода, каждый ждёт предыдущего",
    groupSidecarCaptionEach:
      "запускаются во время init и работают всю жизнь каждого пода",
    groupAppCaptionEach: "работают вместе всю жизнь каждого пода",
    ngxSnippetsAllowed:
      "Ingress в этом кластере может вставлять сырую конфигурацию nginx через configuration-snippet и server-snippet.",
    ngxSnippetsIgnored:
      "configuration-snippet и server-snippet на Ingress игнорируются, поэтому Ingress с такой аннотацией делает не то, что в ней написано.",
    ngxRiskCritical:
      "Учитываются все аннотации, включая те, что могут исполнять конфигурацию.",
    ngxRiskHigh:
      "Учитываются аннотации до уровня риска High; аннотации уровня Critical, то есть сниппеты, игнорируются.",
    ngxRiskMedium:
      "Учитываются только аннотации риска Low и Medium; всё выше игнорируется.",
    ngxRiskLow:
      "Учитываются только аннотации риска Low; большинство интересных игнорируется.",
    ngxForwardedTrusted:
      "X-Forwarded-For от клиента принимается на веру и передаётся дальше. Это верно за балансировщиком и неверно, когда nginx выставлен наружу напрямую.",
    ngxForwardedReplaced:
      "X-Forwarded-For от клиента заменяется адресом, который nginx увидел на самом деле.",
    ngxForwardedAppended:
      "Адрес клиента дописывается в X-Forwarded-For, а не заменяет его.",
    ngxRealIpFromProxy:
      "Настоящий адрес клиента берётся из proxy protocol или заголовка forwarded, а не из соединения.",
    ngxTrustedRanges:
      "Заголовкам forwarded верят только с {ranges}; отовсюду ещё они игнорируются.",
    ngxServerTokensOn:
      "В заголовке Server каждого ответа указана версия nginx.",
    ngxServerTokensOff:
      "Версия nginx не попадает ни в ответы, ни в страницы ошибок.",
    ngxTlsVersions:
      "Клиентам предлагаются только {versions}; всё старее отклоняется на рукопожатии.",
    ngxHstsOn:
      "Каждый TLS-ответ велит браузеру впредь отказываться от обычного HTTP к этому хосту.",
    ngxHstsOff:
      "Заголовок Strict-Transport-Security не отправляется, поэтому браузер снова попробует обычный HTTP.",
    ngxHstsAge: {
      one: "Браузеру велено помнить это {n} секунду.",
      few: "Браузеру велено помнить это {n} секунды.",
      many: "Браузеру велено помнить это {n} секунд.",
      other: "Браузеру велено помнить это {n} секунды.",
    },
    ngxHttp2On: "На TLS-слушателе предлагается HTTP/2.",
    ngxHttp2Off: "HTTP/2 выключен; все клиенты откатываются на HTTP/1.1.",
    ngxGzipOn: "Ответы сжимаются, прежде чем покинуть nginx.",
    ngxWorkersAuto:
      "По одному воркеру nginx на каждый CPU, разрешённый контейнеру.",
    ngxWorkerConnections:
      "Один воркер держит не больше {count} соединений; сверх того новые ждут.",
    ngxKeepaliveTimeout:
      "Простаивающее соединение клиента держится открытым {wait} секунд, потом nginx его закрывает.",
    ngxKeepaliveRequests:
      "Соединение клиента переиспользуется под {count} запросов, потом закрывается.",
    ngxUpstreamKeepalive:
      "На каждый бэкенд держится открытыми {count} простаивающих соединений для переиспользования.",
    ngxAccessLogOff:
      "В access log ничего не пишется, поэтому в логах этого контроллера не будет запроса, который до него дошёл.",
    ngxErrorDebug:
      "В error log пишется всё, включая подробности по каждому запросу.",
    ngxErrorInfo:
      "В error log пишутся информационные сообщения и всё, что серьёзнее.",
    ngxErrorNotice: "В error log пишутся уведомления и всё, что серьёзнее.",
    ngxErrorWarn: "В error log пишутся предупреждения и всё, что серьёзнее.",
    ngxErrorError: "В error log пишутся только ошибки.",
    ngxModsecOn:
      "Каждый запрос проходит через ModSecurity, прежде чем попасть на бэкенд.",
    ngxModsecOwasp:
      "ModSecurity работает с загруженным основным набором правил OWASP.",
    nginxRewriteTarget:
      "Путь переписывается в {target}, прежде чем его увидит бэкенд.",
    nginxAppRoot: "Запрос к / перенаправляется на {root}.",
    nginxPermanentRedirect:
      "Каждый запрос сюда отвечает постоянным перенаправлением на {to}; до бэкенда дело не доходит.",
    nginxTemporalRedirect:
      "Каждый запрос сюда отвечает временным перенаправлением на {to}.",
    nginxUpstreamHost:
      "Бэкенду отправляется Host: {host}, а не то имя хоста, которое запросил клиент.",
    nginxBodyLimit: "Тело запроса больше {limit} отклоняется с кодом 413.",
    nginxHeaderBuffer:
      "Для заголовков ответа бэкенда отводится до {limit}; больший набор заголовков падает с кодом 502.",
    nginxReadTimeout:
      "Между чтениями от бэкенда nginx ждёт до {wait}, потом сдаётся с кодом 504.",
    nginxSendTimeout: "Отправляя запрос бэкенду, nginx ждёт до {wait}.",
    nginxConnectTimeout:
      "Если бэкенд не принимает соединение, nginx сдаётся через {wait}.",
    nginxWhitelist:
      "Обслуживаются только клиенты из {ranges}; любой другой адрес отклоняется с кодом 403.",
    nginxDenylist:
      "Клиенты из {ranges} отклоняются с кодом 403; всех остальных обслуживают.",
    nginxAuthSecret:
      "Имена пользователей и хеши паролей читаются из Secret {secret}.",
    nginxAuthRealm: "Окно ввода пароля в браузере подписано «{realm}».",
    nginxAuthUrl:
      "Каждый запрос сперва уходит на {url}; любой ответ кроме 2xx отклоняет запрос.",
    nginxAuthSignin:
      "Запрос, отклонённый службой аутентификации, перенаправляется на {url} для входа.",
    nginxCorsOrigins: "Кросс-доменные вызовы разрешены с {origins}.",
    nginxCanaryWeightPercent:
      "{weight}% запросов этого хоста идут по этому маршруту вместо того, который он подменяет.",
    nginxCanaryWeightOf:
      "{weight} из каждых {total} запросов к этому хосту идут по этому маршруту вместо того, который он подменяет.",
    nginxCanaryTotal: "Вес выше задан как доля от {total}, а не в процентах.",
    nginxCanaryHeader:
      "Запрос с {header}: always идёт по этому маршруту, а с {header}: never не идёт никогда; это проверяется раньше любого веса.",
    nginxCanaryHeaderValue:
      "Запрос, у которого заголовок {header} в точности равен {wanted}, идёт по этому маршруту.",
    nginxCanaryCookie:
      "Запрос с кукой {cookie}=always идёт по этому маршруту, а с {cookie}=never не идёт никогда.",
    nginxStickyCookieName: "Кука привязки называется {name}.",
    nginxDefaultBackend:
      "Запрос, который этот маршрут обслужить не может, отвечает Service {service}.",
    nginxCustomErrors:
      "Ответ {codes} от бэкенда заменяется телом от бэкенда по умолчанию, а не передаётся как есть.",
    nginxServerAlias: "Этот маршрут отвечает также за {aliases}.",
    nginxSslRedirectOn: "Обычный HTTP отвечает перенаправлением на HTTPS.",
    nginxSslRedirectOff:
      "Обычный HTTP обслуживается как есть, и соединение никто не переводит на HTTPS.",
    nginxForceSslOn:
      "Обычный HTTP перенаправляется на HTTPS, хотя этот Ingress не объявляет своего сертификата.",
    nginxForceSslOff:
      "Принудительное перенаправление на HTTPS здесь выключено.",
    nginxSslPassthrough:
      "TLS передаётся бэкенду нетронутым: nginx ничего не терминирует и не видит пути.",
    nginxBackendHttp: "С бэкендом nginx говорит по обычному HTTP.",
    nginxBackendHttps: "С бэкендом nginx говорит по HTTPS.",
    nginxBackendGrpc: "С бэкендом nginx говорит по gRPC.",
    nginxBackendGrpcs: "С бэкендом nginx говорит по gRPC поверх TLS.",
    nginxBackendFcgi: "С бэкендом nginx говорит по FastCGI.",
    nginxBackendAjp: "С бэкендом nginx говорит по AJP.",
    nginxRegexPaths:
      "Пути этого Ingress читаются как регулярные выражения, а не как префиксы.",
    nginxFromWww:
      "Запрос к www-форме этого хоста перенаправляется на форму без www.",
    nginxBodyUnlimited:
      "Тело запроса принимается любого размера: ограничения нет.",
    nginxBuffered:
      "Ответ буферизуется в nginx, прежде чем хоть что-то дойдёт до клиента.",
    nginxStreamed:
      "Ответ отдаётся клиенту по мере поступления, а именно это нужно долгому опросу или потоку событий.",
    nginxAuthBasic:
      "Каждый запрос обязан нести базовую HTTP-аутентификацию, иначе отказ с кодом 401.",
    nginxAuthDigest:
      "Каждый запрос обязан нести digest-аутентификацию HTTP, иначе отказ с кодом 401.",
    nginxCorsOn:
      "Браузеру с другого источника разрешено обращаться к этому маршруту.",
    nginxCanaryOn:
      "Это второй маршрут для хоста, который уже обслуживает другой Ingress, и nginx отдаёт ему часть трафика этого хоста.",
    nginxCanaryOff:
      "Канареечная маршрутизация здесь выключена, маршрут обслуживается как обычный.",
    nginxStickyCookie:
      "Один клиент попадает в один и тот же под бэкенда по куке, которую ставит nginx.",
    nginxStickyRebalance:
      "При смене набора подов привязка сбрасывается, поэтому развёртывание перераспределяет нагрузку.",
    nginxStickyPersist:
      "Клиент остаётся привязан к своему поду и после развёртываний, поэтому расширение не забирает долю текущего трафика.",
    nginxRoundRobin: "Запросы уходят в поды бэкенда по очереди.",
    nginxLeastTime:
      "Каждый запрос уходит в под, который отвечает быстрее всех.",
    nginxServiceUpstream:
      "Запросы идут на cluster IP Service, а не в его поды: какой под получит запрос, решает kube-proxy, а nginx эндпоинтов вообще не видит.",
    nginxRawUnknownKey:
      "Показано как написано: у приложения нет фразы для этого ключа, а выдуманная была бы хуже самого ключа.",
    nginxRawUnknownValue:
      "Показано как написано: ключ приложению знаком, а значение имеет форму, которую оно назвать не может.",
    nginxRawSnippet:
      "Сырая конфигурация nginx, вставляемая в блок server дословно. Показана ровно как написана: приложение её не пересказывает, потому что она может переписать, перенаправить или запретить что угодно на этом маршруте.",
    revisionCurrent: "{said}, текущая",
    rolloutSeen: "готово {ready} из {desired}",
    rolloutSeenRevision: "готово {ready} из {desired}, ревизия {revision}",
    nodeCordonedWord: "закрыт для планирования",
    ciliumSelectsAll: "все эндпоинты в области действия",
    ciliumSelectsNodes: "узлы, по nodeSelector; ни одного эндпоинта",
    ciliumCovered: "под политикой",
    ciliumPartly: "ограничен только {direction}",
    ciliumUnrestricted: "ничем не ограничен",
    ciliumOnlyRejected: "только отвергнутые",
    ciliumCannotSay: "нельзя сказать",
    ciliumEnforcesNothing: "отвергнута, ничего не применяет",
    ciliumNotAnswered: "агент про неё не ответил",
    ciliumDirectionRestricted: "ограничивают",
    ciliumDirectionOnlyRejected: "его называют только отвергнутые политики",
    ciliumDirectionOpen: "не ограничен ни одной политикой",
    ciliumDirectionCannotSay: "нельзя сказать",
    ciliumNetworkPoliciesUnread: "NetworkPolicy прочитать не удалось",
    ciliumFindingKubernetesUnread:
      "NetworkPolicy прочитать не удалось. Cilium применяет и их, поэтому ни один эндпоинт здесь не назван неограниченным: направление, которое не ограничивает ни одна политика Cilium, помечено как «нельзя сказать».",
    ciliumUnreadablePolicies: {
      one: "ещё {n} политика называет эндпоинты там, куда это окно не смотрит",
      few: "ещё {n} политики называют эндпоинты там, куда это окно не смотрит",
      many: "ещё {n} политик называют эндпоинты там, куда это окно не смотрит",
      other:
        "ещё {n} политики называют эндпоинты там, куда это окно не смотрит",
    },
    ciliumFindingRejected: {
      one: "{n} политику оператор отверг, и она ничего не применяет",
      few: "{n} политики оператор отверг, и они ничего не применяют",
      many: "{n} политик оператор отверг, и они ничего не применяют",
      other: "{n} политики оператор отверг, и они ничего не применяют",
    },
    ciliumFindingOnlyRejected: {
      one: "{n} эндпоинт выбирают только отвергнутые политики: он выглядит закрытым, но не закрыт",
      few: "{n} эндпоинта выбирают только отвергнутые политики: они выглядят закрытыми, но не закрыты",
      many: "{n} эндпоинтов выбирают только отвергнутые политики: они выглядят закрытыми, но не закрыты",
      other:
        "{n} эндпоинта выбирают только отвергнутые политики: они выглядят закрытыми, но не закрыты",
    },
    ciliumFindingUnrestricted: {
      one: "{n} эндпоинт, который ни одна политика не ограничивает ни в одном направлении",
      few: "{n} эндпоинта, которые ни одна политика не ограничивает ни в одном направлении",
      many: "{n} эндпоинтов, которые ни одна политика не ограничивает ни в одном направлении",
      other:
        "{n} эндпоинта, которые ни одна политика не ограничивает ни в одном направлении",
    },
    ciliumOpenElsewhere: {
      one: "Ещё {n} эндпоинт, который не ограничивает ни одна политика, находится там, куда это окно не смотрит. Число в боковой панели считает и его.",
      few: "Ещё {n} эндпоинта, которые не ограничивает ни одна политика, находятся там, куда это окно не смотрит. Число в боковой панели считает и их.",
      many: "Ещё {n} эндпоинтов, которые не ограничивает ни одна политика, находятся там, куда это окно не смотрит. Число в боковой панели считает и их.",
      other:
        "Ещё {n} эндпоинта, которые не ограничивает ни одна политика, находятся там, куда это окно не смотрит. Число в боковой панели считает и их.",
    },
    ciliumNotOnTheWire: "записано там, куда это окно не смотрит",
    ciliumAndExpressions: {
      one: "и {n} выражение",
      few: "и {n} выражения",
      many: "и {n} выражений",
      other: "и {n} выражения",
    },
    ciliumSelectsByExpression: {
      one: "по {n} выражению",
      few: "по {n} выражениям",
      many: "по {n} выражениям",
      other: "по {n} выражения",
    },
    ciliumIngressRules: {
      one: "{n} входящее",
      few: "{n} входящих",
      many: "{n} входящих",
      other: "{n} входящих",
    },
    ciliumEgressRules: {
      one: "{n} исходящее",
      few: "{n} исходящих",
      many: "{n} исходящих",
      other: "{n} исходящих",
    },
    ciliumDenies: {
      one: "{n} запрещающее",
      few: "{n} запрещающих",
      many: "{n} запрещающих",
      other: "{n} запрещающих",
    },
    ciliumLeavesCluster: "за пределы кластера",
    lbWaiting: "ожидает адрес",
    lbNeverAssigned: "некому назначить",
    lbWaitingWhy:
      "Kubernetes сам этот адрес не назначает, это делает реализация балансировщика в кластере. У других Service типа LoadBalancer здесь адреса есть, значит, она существует, и этот Service ждёт своего адреса.",
    lbNeverAssignedWhy:
      "Kubernetes сам этот адрес не назначает, это делает реализация балансировщика в кластере. Ни у одного Service типа LoadBalancer в этом кластере адреса нет: здесь его никто никогда не назначал, и этот адрес может не появиться вовсе.",
    lbCannotTellWhy:
      "Kubernetes сам этот адрес не назначает, это делает реализация балансировщика в кластере. Есть ли она в этом кластере, выяснить не удалось: {why}.",
    lbNotReadYet: "остальные Service ещё читаются",
    lbNodePortFallback:
      "Пока что он отвечает на NodePort каждого узла: {ports}.",
    healthDnsAlias: "DNS-псевдоним",
    healthDnsAliasWhy:
      "Service типа ExternalName отвечает другим DNS-именем, эндпоинтов у него нет.",
    healthByHand: "вручную",
    healthByHandWhy: {
      one: "У этого Service нет селектора: его {n} адрес записан вручную или другим контроллером, а не взят из подов, которые видит приложение, и здесь его никто не проверял.",
      few: "У этого Service нет селектора: его {n} адреса записаны вручную или другим контроллером, а не взяты из подов, которые видит приложение, и здесь их никто не проверял.",
      many: "У этого Service нет селектора: его {n} адресов записаны вручную или другим контроллером, а не взяты из подов, которые видит приложение, и здесь их никто не проверял.",
      other:
        "У этого Service нет селектора: его {n} адреса записаны вручную или другим контроллером, а не взяты из подов, которые видит приложение, и здесь их никто не проверял.",
    },
    healthByHandNotReady: {
      one: "{n} из них помечен как не готовый.",
      few: "{n} из них помечены как не готовые.",
      many: "{n} из них помечены как не готовые.",
      other: "{n} из них помечены как не готовые.",
    },
    healthStillReading: "ещё читается",
    healthNothingServesClass:
      "В этом кластере нет IngressClass с именем {name}, поэтому этот Ingress никто не обрабатывает",
    healthNoClassNoDefault:
      "IngressClass не указан, а класса по умолчанию в кластере нет, и этот Ingress никто не обрабатывает",
    healthNoTlsSecret: "Нет Secret с именем {name} для его TLS",
    healthClaimUnrecorded:
      "Его класс {name} задан аннотацией kubernetes.io/ingress.class, а IngressClass с таким именем нет, поэтому в кластере не записано, обрабатывает ли его какой-нибудь контроллер, и адреса у него пока нет",
    healthTlsUnasked:
      "Нет Secret с именем {name} для его TLS, а у контроллера не спрашивали, отдаёт ли он эти хосты по TLS вообще",
    healthBackendDown: "Service {name} не принимает трафик",
    healthBackendWhy: "Service {name}: {why}",
    healthNoController: "нет контроллера",
    healthNoEndpoints: "нет эндпоинтов",
    healthComingUp: "запускается",
    healthIdle: "простаивает",
    healthDrainingWhy:
      "Ни один его адрес не готов, поэтому трафик идёт на те, что дорабатывают свои соединения, пока они не исчезнут",
    healthBackendIdle:
      "У Service {name} нет подов намеренно: нагрузка за ним масштабирована до нуля",
    healthBackendStarting: "Service {name} запускается: его поды ещё стартуют",
    healthBackendStartingShort: "бэкенд запускается",
    healthBackendUnconfirmed:
      "У Service {name} нет готовых адресов, а его поды прочитать не удалось, поэтому неизвестно, запускаются ли они ещё",
    healthBackendUnconfirmedShort: "бэкенд не проверен",
    healthBackendIdleShort: "бэкенд простаивает",
    healthPoliciesUnread:
      "NetworkPolicy над его подами прочитать не удалось, поэтому не проверено, закрывает ли какая-то из них эти поды: {why}",
    healthPoliciesOverlaid:
      "Одни только NetworkPolicy ({policies}) не пускают к этим подам ни одно подключение. Но над ними действуют ещё и объекты {kinds}, которые здесь не читаются, а разрешённое ими NetworkPolicy не отменяет, поэтому не проверено, закрыты ли поды.",
    healthBackendPoliciesUnread:
      "Service {name}: NetworkPolicy над его подами прочитать не удалось, поэтому не проверено, может ли подключиться {client}: {why}",
    healthBackendEgressUnread:
      "Service {name}: NetworkPolicy над собственными подами {client} прочитать не удалось, поэтому не проверено, может ли он подключиться: {why}",
    healthMissingBackend: "нет бэкенда",
    healthMissingTlsSecret: "нет Secret для TLS",
    healthBackendDownShort: "бэкенд недоступен",
    healthNoAddressYet: "адреса пока нет",
    healthNoAddressYetWhy:
      "Контроллер его класса есть, но адрес для этого Ingress он ещё не опубликовал.",
    healthServed: "обслуживается",
    sliceNoPorts: "нет, поэтому на эти адреса ничего не направляется",
    podFilterMatching: "Поды, подходящие под {selector}, в {namespaces}",
    podFilterEvery: "Все поды в {namespaces}",
    podFilterEveryNamespace: "любом пространстве имён",
    podFilterClear: "Показать все поды",
    podFilterUnreadable:
      "Этот селектор прочитать не удалось, поэтому ни один под не показан как подходящий: {selector}",
    podFilterOutside:
      "{namespaces} не входит в пространства имён, на которые смотрит это окно, поэтому его поды здесь не читались.",
    podFilterOutsideAll:
      "Этот селектор охватывает все пространства имён, а окно смотрит только на часть из них.",
    podFilterLookThere: "Посмотреть там",
    podIngressIsolated:
      "изолирован: входит только то, что разрешают эти политики",
    podIngressOpen: "не изолирован: подключиться может любой под",
    podEgressIsolated:
      "изолирован: выходит только то, что разрешают эти политики",
    podEgressOpen: "не изолирован: может подключаться куда угодно",
    podPoliciesCannotSay: "нельзя сказать",
    podPoliciesOpenWhy:
      "Ни одна NetworkPolicy в этом пространстве имён не выбирает этот под, указав {direction} в policyTypes. Собственные виды политик сетевого плагина здесь не читаются и всё же могут его ограничивать.",
    podPoliciesDeniesAll:
      "Ничего не пропускает: указывает {direction} и не перечисляет ни одного правила.",
    podPoliciesReading: "Читаются NetworkPolicy этого пространства имён…",
    podPoliciesUndecided:
      "Выбирают ли эти политики этот под, вычислить нельзя: {names}",
  },
  cluster: {
    metricsRestore: "Показать статус метрик",
    metricsHidden: "Подсказка о метриках скрыта для {context}",
    integrationsHint:
      "Что есть у этого кластера из того, чем приложение умеет пользоваться. Большая часть определяется по наличию CRD; всё, у чего есть собственный адрес, настраивается здесь, отдельно для каждого кластера.",
    configuredGroup: "Настроены: адрес для каждого кластера",
    detectedGroup: "Найдены в этом кластере",
    operatorsGroup:
      "Операторы: контроллер в кластере, который ведёт для вас базу данных",
    refusalNotNow: "Пока отказано",
    refusalNothingWouldReplaceIt: "Некому пересоздать",
    refusalHoldsLocalData: "Держит локальные данные",
    refusalOther: "Отказано",
    refusalUnanswered: "Нет ответа на запрос о выселении",
    nameMissingParens: "{name} (отсутствует)",
    noClusterSelected: "Кластер не выбран",
    criticalNoticeTitle: "Критическая инфраструктура",
    criticalNoticeBody:
      "Это {context}. Что бы здесь ни делалось, делается там. Введите имя кластера, чтобы продолжить.",
    criticalStripe: "Критический: {context}",
    metricsNotInstalled:
      "metrics-server не установлен, поэтому CPU и память не показаны",
    metricsNotInstalledBody:
      "Установить его может тот, кто отвечает за кластер. Приложение проверяет снова раз в несколько минут.",
    metricsForbidden:
      "Метрики недоступны с этими правами, поэтому CPU и память не показаны",
    metricsForbiddenBody:
      "Для чтения metrics.k8s.io нужна роль, которая это разрешает. Приложение проверяет снова раз в несколько минут, а не при каждом обновлении.",
    metricsError:
      "API метрик отвечает ошибкой, поэтому CPU и памяти может не быть",
    metricsErrorBody:
      "Кластер ответил ошибкой. Запрос повторяется по обычному расписанию.",
    metricsRefusedSince: "Отказ с {time}",
    metricsFailingSince: "Сбои с {time}",
    metricsNotAnswering:
      "API метрик не отвечает, поэтому CPU и память не показаны",
    metricsNotAnsweringBody:
      "Возможно, его сервер перезапускается или переезжает на другой узел. Приложение спрашивает снова.",
    metricsSilentSince: "Не отвечает с {time}",
    metricsShortNotAnswering: "API метрик не отвечает",
    metricsCheckAgain: "Проверить снова",
    metricsChecking: "Проверяем…",
    metricsHideForCluster: "Скрыть для этого кластера",
    metricsShortNotInstalled: "metrics-server не установлен",
    metricsShortForbidden: "метрики недоступны с этими правами",
    metricsShortError: "API метрик отвечает ошибкой",
    metricNotAvailable: "н/д",
    metricPrintedUnknown:
      "Кластер вывел <unknown>: эту метрику не удалось прочитать",
    metricNoSampleYet: "замера пока нет",
    sizeB: "{n} Б",
    sizeKi: "{n} КиБ",
    sizeMi: "{n} МиБ",
    sizeGi: "{n} ГиБ",
    sizeTi: "{n} ТиБ",
    sizePi: "{n} ПиБ",
    podMetricsLabel: "метрики подов",
    markBroken: "сломано",
    markUnchecked: "не проверено",
    markWorthALook: "стоит взглянуть",
    spotNodeWarning:
      "Облако может забрать этот узел в любой момент. Если поды уходят отсюда, так и задумано, это не сбой.",
    unknownAge: "Неизвестно",
    freshPolling: "опрос",
    freshPollingNote:
      "На этом экране нет слежения: он перечитывает кластер по таймеру.",
    clustersInKubeconfig: "Кластеры из kubeconfig",
    healthAllClusters: "Состояние кластеров",
    healthAllClustersHint:
      "Каждый кластер читается отдельно. Нечитаемый кластер не показывается исправным.",
    healthLastRead: "прочитан",
    healthNeverRead: "ещё не читался",
    healthReadFailed: "чтение не удалось",
    healthReading: "читается",
    healthConnected: "подключён",
    healthNotConnected: "не подключён",
    healthRetry: "Прочитать {context} ещё раз",
    healthHealthy: "всё в порядке",
    healthAttention: "требует внимания",
    healthUnread: "прочитано не полностью",
    healthFailed: "прочитать не удалось",
    recent: "Недавние",
    allContexts: "Все контексты",
    rename: "переименовать",
    freshLive: "онлайн",
    freshSlowed: "опрос реже обычного",
    freshOffline: "нет связи",
    freshStale: "чтение не удаётся",
    freshAnswerAge: "последний ответ {age} назад",
    countClusterWide:
      "Посчитано по всему кластеру, а не только по пространствам имён этого окна.",
    countsKindRefused:
      "Последнее чтение этого не удалось или было отклонено, поэтому число может быть не актуальным.",
    freshLiveNote:
      "Кластер присылает изменения на этот экран по мере их появления.",
    freshSlowedNote:
      "Здесь давно ничего не менялось, поэтому экран перечитывается реже. Любое действие на странице возвращает обычную частоту.",
    freshOfflineNote: "Нет подключения. Ничто на этом экране не обновляется.",
    freshStaleNote:
      "Последнее чтение не удалось, поэтому на экране данные последнего успешного чтения.",
    freshPartlyUnread: "прочитано не всё",
    freshPartlyUnreadNote:
      "Сам объект читается, но эти чтения не ответили: {reads}. Того, что они показали бы, на этой странице нет.",
    freshPartlyUnreadChecksNote:
      "Обзор читается, но эти проверки не ответили: {reads}. Того, что они нашли бы, на этой странице нет.",
    freshBehind: "ещё читается",
    freshReading: "читается",
    freshReadingRowNote:
      "Пока панель сама не прочитала объект, она показывает его строку из списка.",
    freshBehindNote:
      "Чтение этого экрана ждёт ответа кластера дольше {slow} с, поэтому на экране последний полученный ответ. Через {deadline} с приложение перестанет ждать и сообщит об этом.",
    freshRefused: "отказано",
    freshRefusedNote:
      "Кластер отказал в последнем чтении, и сам экран больше не спрашивает. Кнопка «Прочитать ещё раз» спросит снова.",
    freshNeverReadNote: "Чтение не удалось, а успешных чтений ещё не было.",
    lastRead: "Прочитано",
    justNow: "только что",
    agoSuffix: "назад.",
    connectingToLower: "подключение к {context}…",
    notConnectedLower: "нет подключения",
    throughProxy: "через kubectl proxy",
    throughProxyHint:
      "Собственные учётные данные приложения отклонены, поэтому сессия идёт через kubectl proxy, который приложение запустило. Ключи держит и обновляет kubectl.",
    proxyNoKubectl:
      "kubectl нет в пути поиска. С ним Rubick попробовал бы kubectl proxy как второй путь.",
    proxyFailed: "kubectl proxy тоже не смог подключиться ({kubectl}):",
    proxyFailedToo: "kubectl proxy тоже не смог подключиться.",
    tunnelWaking: "подключение…",
    linkCopied: "Скопировано, где вы сейчас",
    objectLinkCopied: "Скопирована ссылка на {name}",
    linkOpened: "Открыто по ссылке. Вы смотрите на кластер сейчас.",
    linkOpenedShort: "Открыто по ссылке",
    linkOpenedAtShort: "Открыто по ссылке, снятой {when}",
    linkOpenedAt:
      "Открыто по ссылке, снятой {when}. Вы смотрите на кластер сейчас, а не на то, что он показывал тогда.",
    linkContextMissing:
      "Ссылка указывает на кластер {context}, которого нет в этом kubeconfig. Ничего не открыто.",
    linkContextMissingKnown:
      "Кластеры здесь: {known}. Похожее имя ещё не значит, что это тот же кластер, поэтому приложение ничего не выбрало за вас.",
    linkContextMissingNone: "На этой машине ещё не настроен ни один кластер.",
    linkOpenClusters: "Настройки › Кластеры",
    linkDismiss: "Скрыть",
    tunnelAsleep: "спит",
    renameOrRecolour: "Переименовать {name} или изменить цвет",
    called: "Название",
    colour: "Цвет",
    hueDefault: "По умолчанию",
    hueGreen: "Зелёный",
    hueCyan: "Голубой",
    hueBlue: "Синий",
    hueViolet: "Фиолетовый",
    huePink: "Розовый",
    whatToCall: "Как называть {context}",
    currentScope: "текущая область",
    sessionRefusedNamed: "{context} больше не принимает эту сессию",
    sessionRefused: "Эту сессию больше не принимают",
    credentialsExpiredAgo:
      "Учётные данные, с которыми подключено это окно, истекли {since} назад. ",
    credentialsRefusedAgo:
      "Кластер отклонил учётные данные этого окна {since} назад. ",
    credentialsExpiredBody:
      "В тот момент каждый список, счётчик и график в этом окне перестали быть достоверными, поэтому здесь эта страница, а не экран пустых.",
    renewalWasScheduled:
      "Окно собиралось обновить их тихо до истечения, и кластер всё равно их отклонил. ",
    renewalNoDeadline:
      "Плагин учётных данных не назвал срока, поэтому не было момента, до которого их можно было обновить, и заранее сделать было нечего. ",
    renewalPassed:
      "К моменту, когда окно посмотрело, срок уже прошёл, так что обновлять заранее было уже не перед чем. ",
    renewalFailed:
      "Тихое обновление пробовали, и оно не вернулось. Это сбой чтения, а не что-то про вас. ",
    renewalRanOut:
      "Тихое обновление пробовали во все моменты, на которые оставалось место, и плагин каждый раз отдавал те же учётные данные, так что подставить было нечего. ",
    renewalLastChance:
      "Тихое обновление пробовали, пока данные ещё принимали, и плагин отдал те же самые. Ещё одна попытка назначена сразу после истечения: некоторые плагины не выпускают новые, пока старые живы. ",
    renewalNeedsYouBody:
      "Окно пробовало обновить их тихо, но плагину понадобился человек, поэтому вы и видите этот экран. ",
    renewalDelegated:
      "Учётные данные этой сессии держит и обновляет kubectl, так что отказ пришёл с его стороны. ",
    renewalUnknown: "",
    renewalNeedsYou: "нужен вход",
    renewalNeedsYouHint:
      "Фоновое обновление этой сессии потребовало человека и остановилось. Пока всё работает: текущие учётные данные ещё принимают, а войти попросят, когда они истекут.",
    renewalRanOutHint:
      "Плагин учётных данных каждый раз отдавал те же данные, что уже используются, поэтому подставить до истечения было нечего. Пока всё работает, а войти попросят, когда они истекут.",
    loginGoogle: "Войти через Google Cloud",
    loginGoogleAdc: "Войти через Google Cloud ADC",
    loginAws: "Войти через AWS SSO",
    loginAzure: "Войти через Microsoft Azure",
    loginBrowser:
      "Завершите вход в браузере. Rubick сам подключится к кластеру.",
    loginWillOpen: "После входа в браузере Rubick подключится к кластеру.",
    loginTerminal: "Открыть терминал плагина",
    loginAccount: "Аккаунт",
    loginLast: "Последний вход",
    loginChoose: "Выбрать в браузере",
    loginUseAnother: "Другой аккаунт",
    loginUseLast: "Вернуть прежний",
    loginAwsProfile: "Профиль AWS",
    loginPickAws: "Выберите профиль AWS",
    loginNoAws: "Профилей AWS нет. Для входа настройте AWS SSO.",
    loginLastAws: "Последний профиль AWS",
    loginLastTenant: "Последний тенант",
    loginAnyTenant: "Не задан",
    loginUseAnotherTenant: "Другой тенант",
    loginUseLastTenant: "Вернуть прежний",
    loginRememberTenant:
      "Войдите через Microsoft. После подключения Rubick запомнит тенант.",
    loginRememberAws:
      "Rubick запомнит этот профиль после подключения к кластеру.",
    loginRemember:
      "Rubick запомнит email, если кластер подтвердит его при подключении.",
    loginProfile: "Профиль",
    loginProject: "Проект",
    loginTenant: "Тенант",
    loginChecking: "Проверяем настройки входа…",
    loginReadFailed: "Не удалось прочитать настройки входа в облако.",
    loginReadAgain: "Перечитать настройки входа",
    loginCheck: "Проверить",
    loginWatching: "Проверяем вход каждые {seconds} с.",
    loginWaiting: "Вход пока не подтверждён. Проверяем каждые {seconds} с.",
    loginCheckUnknown: "Не удалось проверить вход. Повторим через {seconds} с.",
    loginExisting: "В CLI уже есть сессия. После входа нажмите «Проверить».",
    loginVerified: "Вход подтверждён. Подключаемся к кластеру…",
    loginStopped:
      "Автопроверка остановлена. Нажмите «Проверить», чтобы продолжить.",
    loginCheckTimeout: "CLI не ответила. Повторим через {seconds} с.",
    loginUnavailable:
      "Не удалось запустить облачную CLI. Проверьте установку и путь к ней.",
    loginFailed:
      "Вход не завершён. Проверьте профиль CLI и попробуйте ещё раз.",
    loginAwsFailed:
      "Вход не завершён. Проверьте, настроен ли SSO для этого профиля AWS.",
    loginChanged:
      "Настройки входа изменились. Проверьте их перед повторной попыткой.",
    loginTimeout:
      "Вход в браузере занял больше пяти минут. Попробуйте ещё раз.",
    loginCancelled: "Вход отменён.",
    loginSetup: "Настройка CLI",
    loginCopy: "Скопировать команду",
    loginCopied: "Команда входа скопирована. Вставьте её в терминал.",
    loginCommand: "Команда для терминала",
    healthy: "В порядке",
    schedulerHeadroom: "Запас планировщика",
    undated: "без даты",
    attentionOngoing: "продолжается",
    headroomClusterWide: "по всему кластеру, независимо от области",
    attentionRowStale:
      "Последние известные данные: чтение, на котором стоит эта строка, не удалось, она могла измениться",
    headroomLegend:
      "запросы к доступному · засечка показывает текущее потребление",
    headroomLegendNoMetrics:
      "запросы к доступному · текущее потребление недоступно из API метрик",
    warningEvents: "Предупреждающие события",
    warningEventsScope: "за последний час, по причинам",
    warningOlder: "+{n} с {since}",
    warningOlderOnly: "×{n} с {since}",
    warningOlderHint: {
      one: "{n} повтор события, впервые замеченного в {since}, ещё до последнего часа. Кластер считает повторы события за всю его жизнь, поэтому пришёлся ли он на последний час, не записано.",
      few: "{n} повтора событий, впервые замеченных в {since}, ещё до последнего часа. Кластер считает повторы события за всю его жизнь, поэтому сколько из них пришлось на последний час, не записано.",
      many: "{n} повторов событий, впервые замеченных в {since}, ещё до последнего часа. Кластер считает повторы события за всю его жизнь, поэтому сколько из них пришлось на последний час, не записано.",
      other:
        "{n} повтора событий, впервые замеченных в {since}, ещё до последнего часа. Кластер считает повторы события за всю его жизнь, поэтому сколько из них пришлось на последний час, не записано.",
    },
    warningEventsUnread:
      "События Warning: {said}. Части предупреждений здесь может не быть.",
    noCluster: "нет кластера",
    missingBadge: "отсутствует",
    missingTabHint:
      "Этого кластера больше нет в kubeconfig, поэтому вкладку нельзя подключить.",
    allNamespaces: "Все пространства имён",
    namespaces: "Пространства имён",
    namespaceLimitRefused:
      "Нельзя следить ещё и за {namespace}: окно читает не больше {limit} пространств имён сразу. Откройте его отдельно.",
    namespaceLimitFull: {
      one: "Окно читает сразу не больше {n} пространства имён.",
      few: "Окно читает сразу не больше {n} пространств имён.",
      many: "Окно читает сразу не больше {n} пространств имён.",
      other: "Окно читает сразу не больше {n} пространства имён.",
    },
    namespaceScopeCount: {
      one: "Выбрано {n} пространство имён, не больше {limit} сразу; все списки сужены до него.",
      few: "Выбрано {n} пространства имён, не больше {limit} сразу; все списки сужены до них.",
      many: "Выбрано {n} пространств имён, не больше {limit} сразу; все списки сужены до них.",
      other:
        "Выбрано {n} пространства имён, не больше {limit} сразу; все списки сужены до них.",
    },
    namespaceScopeOfListed: {
      one: "Выбрано {selected} из {n} пространства имён, не больше {limit} сразу; все списки сужены до них.",
      few: "Выбрано {selected} из {n} пространств имён, не больше {limit} сразу; все списки сужены до них.",
      many: "Выбрано {selected} из {n} пространств имён, не больше {limit} сразу; все списки сужены до них.",
      other:
        "Выбрано {selected} из {n} пространства имён, не больше {limit} сразу; все списки сужены до них.",
    },
    namespaceMultiHint:
      "Чтобы следить сразу за несколькими пространствами имён (до {limit}), используйте {click}+щелчок, {enter} или флажок.",
    whatCanIDoIn: "Что мне можно в {namespace}?",
    whatCanIDo: "Что мне здесь можно?",
    countsUnread: "не посчитано",
    countsHeld: "посчитано до переключения, читаем заново",
    countsHeldAt: "Посчитано {ago}, до переключения. Читаем заново.",
    countsFollowed:
      "Обновляется вслед за изменениями в кластере. Посчитано в {at}.",
    countsEvery:
      "Посчитано в {at}, пересчитывается не реже чем раз в {every} с.",
    countsAt: "Посчитано в {at}.",
    countsLate: "Ещё читается. Это число посчитано в {at}.",
    countsLateAll:
      "Счётчики ещё читаются. На экране значения, посчитанные в {at}.",
    countsFailed: "Пересчитать не удалось. Это число посчитано в {at}.",
    countsFailedAll:
      "Пересчитать не удалось. На экране значения, посчитанные в {at}.",
    countsFollowedLive:
      "Обновляется вслед за изменениями в кластере, как и открытая страница.",
    eventsCountWindow:
      "Все объекты Event, которые кластер ещё хранит, любой давности, как в списке «Все события». Истории считают только своё окно.",
    countPartialAtLeast: "не меньше {n}, посчитаны не все пространства имён",
    countPartialCounted: "Посчитано {n} в {names}.",
    countPartialRefused:
      "В {names} кластер отказался отдать список, так что всего может быть больше.",
    countPartialUnread:
      "В {names} список посчитать не удалось, так что всего может быть больше.",
    podsNotCounted: "поды не посчитаны {where}",
    podsNotCountedBare: "поды не посчитаны",
    notReadWhere: "не прочитано {where}",
    countsIn: "в {scope}",
    countsInAll: "во всех пространствах имён",
    countsInMany: {
      one: "в {n} пространстве имён",
      few: "в {n} пространствах имён",
      many: "в {n} пространствах имён",
      other: "в {n} пространствах имён",
    },
    clusterWideCounts: "По всему кластеру: {pods} · {problems}",
    clusterWideUnread:
      "Весь кластер с этими правами прочитать нельзя, поэтому считается только эта область.",
    nsFromKubeconfig: "из kubeconfig",
    nsRecent: "недавнее",
    nsAsTyped: "нажмите Enter",
    nsNotListed: "нет в списке",
    scopeMissingTitle: {
      one: "В кластере нет пространства имён {names}",
      few: "В кластере нет пространств имён {names}",
      many: "В кластере нет пространств имён {names}",
      other: "В кластере нет пространств имён {names}",
    },
    scopeMissingBody: {
      one: "Его нет в списке пространств имён кластера. Страница о нём показала бы пустые списки и нули и выглядела бы как спокойное пространство имён, а не как отсутствующее.",
      few: "Их нет в списке пространств имён кластера. Страница о них показала бы пустые списки и нули и выглядела бы как спокойные пространства имён, а не как отсутствующие.",
      many: "Их нет в списке пространств имён кластера. Страница о них показала бы пустые списки и нули и выглядела бы как спокойные пространства имён, а не как отсутствующие.",
      other:
        "Их нет в списке пространств имён кластера. Страница о них показала бы пустые списки и нули и выглядела бы как спокойные пространства имён, а не как отсутствующие.",
    },
    scopeMissingNotice: {
      one: "В кластере нет пространства имён {names}: его нет в списке пространств имён, поэтому ничего на этой странице из него не прочитано.",
      few: "В кластере нет пространств имён {names}: их нет в списке пространств имён, поэтому ничего на этой странице из них не прочитано.",
      many: "В кластере нет пространств имён {names}: их нет в списке пространств имён, поэтому ничего на этой странице из них не прочитано.",
      other:
        "В кластере нет пространств имён {names}: их нет в списке пространств имён, поэтому ничего на этой странице из них не прочитано.",
    },
    scopeMissingNear: "Возможно, имелось в виду",
    scopeMissingCount: {
      one: "В кластере нет пространства имён {names}, считать нечего.",
      few: "В кластере нет пространств имён {names}, считать нечего.",
      many: "В кластере нет пространств имён {names}, считать нечего.",
      other: "В кластере нет пространств имён {names}, считать нечего.",
    },
    scopeMissingStatus: {
      one: "нет пространства имён {names}",
      few: "нет пространств имён {names}",
      many: "нет пространств имён {names}",
      other: "нет пространств имён {names}",
    },
    nsPodsRefused: "список подов запрещён",
    readingKubeconfig: "Читаем ваш kubeconfig…",
    connectACluster: "Подключите кластер",
    pickOneToStart: "в вашем kubeconfig. Выберите один, чтобы начать.",
    readFrom: "Прочитано из",
    defaultLookup: "поиска по умолчанию",
    wasRead: "Прочитан",
    originOverride: "закреплён в настройках",
    originEnv: "из $KUBECONFIG",
    connectingTo: "Подключение к {context}…",
    authPrompt: "Кластер спрашивает, кто вы. Может открыться окно браузера.",
    waitingForApiServer: "Ждём ответа от API-сервера кластера.",
    runningCommand: "Выполняется",
    reaching: "Соединение с",
    didNotAnswer: "Кластер не ответил",
    notReachable:
      "{context} недоступен с этой машины. Возможно, он выключен или доступен только через VPN.",
    couldNotConnect: "Не удалось подключиться к {context}",
    failDns:
      "Имя {host} не разрешается с этой машины. Возможно, оно указано с ошибкой или разрешается только через VPN.",
    failRefused:
      "{host} отклонил соединение: на этом порту никто не слушает, или его не пропустил файрвол.",
    failTimeout:
      "{host} не ответил вовремя. Возможно, он выключен или доступен только через VPN.",
    failTls:
      "TLS-рукопожатие с {host} не удалось: его сертификату этот kubeconfig не доверяет.",
    failCredentials:
      "Кластер ответил и отклонил эти учётные данные. Войдите заново или обновите токен.",
    failSignIn: "Вход не удался ещё до обращения к кластеру.",
    failSignInTimeout: "Время на вход истекло. Попробуйте ещё раз.",
    failSignInWindow: "Не удалось открыть окно входа. Попробуйте ещё раз.",
    failPlugin: "Плагин {plugin} не смог получить учётные данные.",
    backToConnected: "Вернуться к {context}, он всё ещё подключён",
    orPickAnother: "или выберите другой ниже",
    server: "Сервер",
    allClusters: "все кластеры",
    liveInline: "подключён",
    notConnectedInline: "не подключён",
    connectingInline: "подключение…",
    searchingInline: "поиск…",
    failedInline: "ошибка",
    kindsRefusedHover: "Кластер отказал вашей учётной записи: {kinds}",
    kindsRefusedInHover: "Отказано в {namespaces}: {kinds}",
    kindFailedInHover: "{kind} в {namespaces}: {message}",
    kindsNotListableHover:
      "Кластер отдаёт эти виды без глагола list, поэтому их не может найти ни одна учётная запись: {kinds}",
    otherKindsNotSearched: "в видах ресурсов вне приложения не искали",
    lastUsedAgo: "открывался {age} назад",
    retryInline: "повторить",
    toSearchIt: "искать в нём",
    notInKubeconfig: "нет в kubeconfig",
    resultsAsTheyAnswer: "результаты появляются по мере ответов",
    connectFailed: "не удалось подключиться",
    dotConnected: "подключён",
    dotConnecting: "подключается",
    dotDisconnected: "отключён",
    connectFailedRetry: "{failed}, повторить",
    chooseCluster: "Выбрать кластер",
    signingIn: "Вход…",
    notConnected: "Кластер не подключён",
    connecting: "Подключение…",
    signInAgain: "Войти снова",
    podCount: {
      one: "{n} под",
      few: "{n} пода",
      many: "{n} подов",
      other: "{n} пода",
    },
    problemCount: {
      one: "{n} проблема",
      few: "{n} проблемы",
      many: "{n} проблем",
      other: "{n} проблемы",
    },
    problemCountPartial: {
      one: "{n} проблема · проверено не всё",
      few: "{n} проблемы · проверено не всё",
      many: "{n} проблем · проверено не всё",
      other: "{n} проблемы · проверено не всё",
    },
    problemsNoneNotAllChecked: "проблем не найдено · проверено не всё",
    problemNotRechecked: "не перепроверено",
    problemNotRecheckedAt: "не перепроверено · известно на {time}",
    problemNotRecheckedRefused:
      "Не перепроверено: кластер отклонил чтение, которое проверило бы это снова. Последние известные данные на {time}.",
    problemNotRecheckedFailed:
      "Не перепроверено: чтение, которое проверило бы это снова, не удалось. Последние известные данные на {time}.",
    problemNotRecheckedUnseen:
      "не перепроверено · в этом сеансе ответа не было",
    problemNotRecheckedUnseenTitle:
      "Не перепроверено: ни одно чтение не ответило об этом в этом сеансе, поэтому времени, на которое это известно, нет.",
    unreadOnScreen:
      "Часть чтений, на которых держится это окно, осталась без ответа, поэтому счёт может что-то упускать:",
    unreadOnScreenRefused: "{name}: отказ {ago}, спросим снова до {time}",
    unreadOnScreenFailed: "{name}: чтение не удалось {ago}",
    readIngressClients: "Поды Ingress-контроллера {what}",
    readIngressClientPolicies:
      "NetworkPolicy вокруг Ingress-контроллера {what}",
    readIngressClasses: "IngressClasses",
    readServiceHealth: "Services и то, что за ними стоит",
    finishedOnNode: "Завершились здесь",
    finishedOnNodeNote:
      "Поды в фазе Succeeded и Failed не занимают места на узле, поэтому счётчики подов на этой странице их не учитывают, как и kubectl describe node.",
    attentionNothing: "ничего не требует внимания",
    attentionNoneFound: "проблем не найдено · проверено не всё",
    attentionWaiting:
      "есть изменения · покажем, когда указатель уйдёт со списка",
    attentionNotChecked: "Не проверено",
    attentionUnconfirmed:
      "контроллер говорит {word} уже {age}; поды не прочитаны",
    attentionUnconfirmedUndated: "контроллер говорит {word}; поды не прочитаны",
    attentionReplacedPod: "уже заменён",
    attentionSameCause: "та же причина",
    attentionStillReading: "ещё читается",
    attentionRefused: "доступ запрещён",
    attentionForbidden: "запрос {verb} запрещён",
    attentionClusterWide: "во всём кластере",
    attentionFailed: "не удалось прочитать",
    attentionPartial: "прочитано не полностью",
    attentionStopsAt: "останавливается на {at}",
    attentionInNamespace: "в пространстве имён {namespace}",
    attentionInNamedNamespaces: "в пространствах имён {list}",
    attentionInNamespaces: {
      one: "в {n} пространстве имён",
      few: "в {n} пространствах имён",
      many: "в {n} пространствах имён",
      other: "в {n} пространства имён",
    },
    attentionMore: "и ещё {n}",
    attentionOverall: "в целом",
    podsUnlisted: "Не названы отдельно: {list}",
    podsUnlistedHint:
      "«Требует внимания» называет под отдельно, когда неисправен он сам. Неготовый под засчитывается своей нагрузке или Service, упавшие поды упавшего Job считаются в строке этого Job, а удаляемый под уже уходит.",
    attentionPartly: "проверено не всё",
  },
  settings: {
    showResultsIn: "Показать в разделе «{section}» · {count}",
    installationFailed: "Установка не удалась",
    updateAvailableTitle: "Доступно обновление",
    whatsNew: "Что нового",
    whatsNewHint:
      "Заметки к этой версии, те, что открываются один раз после обновления.",
    searchWhatsNewWords: "release notes changelog что нового заметки к выпуску",
    showWhatsNew: "Показать",
    whatsNewIn: "Что нового в {version}",
    whatsNewSince: "Всё с версии {version}",
    whatsNewAsWritten:
      "Сами заметки приведены по-английски, так, как они записаны в журнале изменений.",
    changelogAdded: "Добавлено",
    changelogChanged: "Изменено",
    changelogFixed: "Исправлено",
    changelogRemoved: "Убрано",
    changelogDeprecated: "Устарело",
    changelogSecurity: "Безопасность",
    changelogPerformance: "Производительность",
    updateAvailableToast:
      "Доступна версия {version}. Загрузить её можно в настройках.",
    notOnPathPlain: "{label} нет в PATH. Укажите путь ниже.",
    provenanceNothingFound: "ничего не найдено",
    provenancePinned: "закреплён здесь, в этом приложении",
    provenanceEnv: "указан в $KUBECONFIG",
    provenanceDefault: "поиск по умолчанию",
    notOnPathSearched: {
      one: "Нет в PATH: проверено {n} место, включая собственное для приложения.",
      few: "Нет в PATH: проверено {n} места, включая собственное для приложения.",
      many: "Нет в PATH: проверено {n} мест, включая собственное для приложения.",
      other:
        "Нет в PATH: проверено {n} места, включая собственное для приложения.",
    },
    provenanceEnvMerged: {
      one: "указан в $KUBECONFIG, объединён ещё с {n} файлом",
      few: "указан в $KUBECONFIG, объединён ещё с {n} файлами",
      many: "указан в $KUBECONFIG, объединён ещё с {n} файлами",
      other: "указан в $KUBECONFIG, объединён ещё с {n} файла",
    },
    searchVersionWords: "build release сборка релиз версия",
    documentation: "Документация",
    documentationHint: "Как устроен Rubick и что показывает каждый экран.",
    openReadme: "README на GitHub",
    searchDocsWords:
      "docs help manual readme github документация справка помощь руководство",
    searchRuntimeWords: "runtime webview среда выполнения",
    searchFrameworkWords: "react typescript фреймворк",
    searchUpdateWords:
      "update upgrade install download обновление обновить установить загрузить",
    searchAutoUpdateWords:
      "auto check background автоматически проверять фоном",
    searchLanguageWords:
      "language locale translation русский язык локаль перевод",
    searchThemeWords: "dark light appearance тёмная светлая тема оформление",
    searchFontSizeWords:
      "font size text zoom scale readability размер шрифта текст масштаб читаемость",
    searchColourWords:
      "color coloring tint kind colour цвет раскраска оттенок вид",
    contextConnected: "подключён",
    contextNotConnected: "не подключён",
    contextCannotConnect: "подключиться нельзя",
    contextCannotTell: "определить нельзя",
    criticalLabel:
      "Критическая инфраструктура: каждое изменение спросит имя кластера",
    criticalGuessed: "Судя по имени, да. Отметьте, чтобы так и было.",

    searchMissingWords: "not found missing path не найден отсутствует путь",
    searchContextWords:
      "context kubeconfig authentication контекст аутентификация",
    searchKubeconfigWords:
      "kubeconfig file source contexts $KUBECONFIG default lookup override файл источник контексты по умолчанию поиск переопределение",
    searchToolsWords:
      "kubectl helm cli tools binary path version инструменты бинарник путь версия",
    searchCloudWords:
      "cloud profiles gcp google azure adc az login credentials облако профили вход учётные данные",
    searchNoContextsWords:
      "no contexts kubeconfig empty clusters нет контекстов пусто кластеры",
    toolsNoProfiles: ": не заданы.",
    toolsNoGcp: "для GCP нет",
    toolsNoAzure: "для Azure нет",
    toolsProfiles: ": {gcp}, {azure}.",
    toolsGcpCount: "{n} GCP",
    toolsAzureCount: "{n} Azure",
    notOnPath: "{label} нет в PATH. Укажите путь ниже.",
    lookingForBinary: "Ищем исполняемый файл…",
    kubeconfigRestored: "Kubeconfig восстановлен",
    kubeconfigUpdated: "Kubeconfig изменён",
    backToDefaultLookup: "Обратно к поиску по умолчанию.",
    wasDefaultLookup: "Был поиск по умолчанию.",
    wasPath: "Было: {path}.",
    revertedToDefault: "Возвращён поиск по умолчанию.",
    undoKubeconfigChange: "Отменить смену kubeconfig",
    selectKubeconfigFile: "Выберите файл kubeconfig",
    restorePreviousFailed: "Не удалось восстановить прежний kubeconfig",
    setKubeconfigFailed: "Не удалось задать путь к kubeconfig",
    clearKubeconfigFailed: "Не удалось снять переопределение kubeconfig",
    pointAtServiceYourself: "Указать Service вручную",
    pointAtServiceHint:
      "Для всего, что говорит на этом API, но не носит имя вендора: VictoriaMetrics называется vmsingle и отвечает на те же запросы.",
    serviceLabel: "Service",
    chooseService: "Выберите Service",
    portLabel: "Порт",
    choosePort: "Выберите порт",
    subpathLabel: "Подпуть",
    subpathHint:
      "То, что идёт после порта, когда API не в корне. VMSingle отдаёт его под /prometheus, а vmselect у VMCluster под /select/0/prometheus. Для обычного Prometheus оставьте пустым.",
    forwardIt: "Пробросить",
    authRunsPlugin: "Запускает {plugin} за токеном.",
    aCredentialPlugin: "плагин учётных данных",
    authClientCertFrom:
      "Клиентский сертификат из {source}. Больше ничего не нужно.",
    authClientCertEmbedded:
      "Клиентский сертификат встроен в файл. Больше ничего не нужно.",
    authTokenFrom: "Bearer-токен, прочитан из {source}.",
    authTokenInFile: "Bearer-токен записан в файле. Больше ничего не нужно.",
    authBasicAs: "Логин и пароль, как {username}.",
    authBasicInFile: "Логин и пароль, хранятся в файле.",
    authProviderNamed: "Провайдер аутентификации {name}, настроен в файле.",
    authUnrecognised:
      "Файл не говорит, как этот контекст аутентифицируется, и приложение не может это определить.",
    forwardingTunnelNote:
      "Проброс {target} на {local}. Если выключено, строка остаётся в боковой панели и открывает туннель по нажатию. Хранится для каждого кластера и только на этой машине.",
    tokenUnchangedPlaceholder: "без изменений; введите, чтобы заменить",
    tokenNewPlaceholder: "вставьте сюда, дальше в это окно он не возвращается",
    credentialStorageNote:
      "Хранится открытым текстом в конфиге приложения, который может прочитать только ваша учётная запись. Отправляется только из бэкенда, обратно в это окно не попадает.",
    lookingEllipsis: "Ищем…",
    readingServices: "Читаем сервисы…",
    couldNotReadSavedConnection:
      "Не удалось прочитать сохранённое подключение.",
    couldNotSaveConnection: "Не удалось сохранить подключение",
    couldNotDisconnect: "Не удалось отключить",
    findVendorInCluster: "Найти {vendor} в этом кластере",
    probeAnswered: "Ответил за {ms} мс",
    probeDidNotAnswer: "Не ответил: {reason}",
    oneAddressPerCluster:
      "Свой адрес на каждый кластер: {vendor} живёт внутри кластера, и у staging он не тот, что у production. Даёт {gives}.",
    addressIsFromHere:
      "Спрашиваем с этой машины, а не изнутри кластера, поэтому внутрикластерное имя вроде {example} не разрешится. Укажите адрес, доступный отсюда, или дайте приложению пробросить порт.",
    openTunnelOnSwitch: "Открывать туннель при переходе на этот кластер",
    sendBearerToken: "Отправлять bearer-токен",
    acceptUntrustedCert:
      "Принимать сертификат, которому эта машина не доверяет",
    noServiceForVendor:
      "В этом кластере нет ни одного Service с меткой или именем для {vendor}. Если он здесь под другим именем, пробросьте его сами и укажите адрес выше.",
    forwardingEllipsis: "проброс…",
    noProfileBoundPrefix:
      "Профиль {vendor} не привязан, поэтому будет использовано то, что",
    noProfileBoundSuffix: " задаёт по умолчанию.",
    bindOne: "Привязать",
    awsNoProfilesPrefix:
      "В приложении нет профилей AWS, поэтому будет использовано то, что",
    awsNoProfilesMid: " задаёт по умолчанию:",
    awsNoProfilesSuffix: ", затем профиль по умолчанию.",
    inWord: "в",
    displayName: "Отображаемое имя",
    region: "Регион",
    auth: "Аутентификация",
    username: "Имя пользователя",
    password: "Пароль",
    token: "Токен",
    importFailed: "Не удалось импортировать",
    themeNamed: "Тема: {theme}",
    sectionAppearance: "Внешний вид",
    sectionAppearanceHint:
      "Выбирается один раз, действует везде и принадлежит вам.",
    sectionClusters: "Кластеры",
    sectionClustersHint:
      "Как приложение подключается к кластерам: файл, в котором они перечислены, учётная запись, под которой оно входит, и программы, которые оно запускает.",
    sectionDiagnostics: "Диагностика",
    sectionDiagnosticsHint: "Что приложение видит на машине, где оно запущено.",
    perfTitle: "Производительность",
    perfRecording: "Запись",
    perfHint:
      "Пока запись включена, приложение замеряет каждый вызов бэкенда, каждую долгую задачу и каждую профилированную отрисовку. Каждый ответ ради подсчёта байтов сериализуется второй раз, поэтому не включайте запись без нужды.",
    perfStart: "Начать",
    perfStop: "Остановить",
    perfSummary:
      "Записано {seconds} с · {ipc} вызовов бэкенда · {tasks} долгих задач.",
    perfTaskSourceObserver: "Долгие задачи от наблюдателя платформы.",
    perfTaskSourceFrames:
      "В этом webview нет наблюдателя долгих задач, поэтому за задачу считается опоздавший кадр.",
    perfCommand: "Команда",
    perfCount: "вызовов",
    perfRows: "строк",
    perfBytes: "байт",
    perfInBackend: "в бэкенде, p50 · max",
    perfNotTimed: "не замеряется",
    perfAtStop: "при остановке",
    perfTasks: "Долгие задачи",
    perfRenders: "Рендер",
    perfNavigation: "Переход",
    perfNoRenders:
      "Нет таймингов рендера: React отдаёт их только из dev-сборки или профилирующей сборки.",
    perfBackend:
      "Бэкенд отправил {events} событий, всего {bytes}, самое большое {max}, изменений watch {changes}.",
    perfCopy: "Копировать отчёт",
    perfCopied: "Отчёт скопирован",
    perfSampled:
      "Перцентили считаются по последним {cap} замерам каждого вида; счётчики и максимумы охватывают всё.",
    perfBackendError: "Бэкенд не ответил: {error}",
    perfRetryStop: "Попробовать остановить ещё раз",
    sectionSharing: "Публикация",
    sectionSharingHint: "Куда можно опубликовать отчёт и каким ключом.",
    sharingTargets: "Места публикации",
    sharingTargetsHint:
      "При публикации вы выбираете одно из них; у каждого свой ключ.",
    searchSharingWords:
      "publish postplan target endpoint key report share публикация место цель ключ отчёт",
    sectionAbout: "О программе",
    sectionAboutHint: "Что это за сборка и как она себя обновляет.",
    sectionHandoff: "Поиск и передача",
    sectionHandoffHint: "Куда уходит поиск и что попадает в передачу.",
    searchEngine: "Поисковик",
    searchEngineHint:
      "В запрос уходят причина сбоя и то, что приложение в нём узнало, но никогда не сырая строка лога. К нему добавляется utm_source=rubick.tech, чтобы сайт видел, откуда пришёл человек.",
    searchEngineCustom: "Свой, любой URL с {q}",
    searchCustomUrl: "Свой URL поиска",
    stripNames: "Вырезать имена из поискового запроса",
    stripNamesHint:
      "Имена подов, пространств имён, образов и хостов заменяются на … до того, как запрос покинет приложение. Выключите, если ваши имена не секретны.",
    handoffLogLines:
      "«Скопировать для агента» и «Поделиться» включают строки лога",
    handoffLogLinesHint:
      "До 40 строк перед последним выходом, как их написал контейнер. Секреты приложение не читает, но если их напечатал сам контейнер, они будут и здесь: пароли, токены и строки подключения вырезаются там, где их видно, и полной эта чистка быть не может.",
    showMostLikely: "Показывать панель «Скорее всего»",
    showMostLikelyHint:
      "Панель появляется только у подов с проблемой, которую приложение может проследить по цепочке. Если её выключить, скроется только панель, а факты останутся на месте.",
    searchHandoffWords:
      "google duckduckgo search agent copy hand-off most likely поиск агент копировать передача скорее всего",
    nothingHereMatches: "здесь ничего не найдено по «{query}»",
    searchSettings: "Поиск по настройкам",
    clearSearch: "Очистить поиск",
    settingsSections: "Разделы настроек",
    navMatching: "{label}, найдено: {n}",
    theme: "Тема",
    themeHint: "«Системная» следует светлой или тёмной теме системы.",
    themeLight: "Светлая",
    themeDark: "Тёмная",
    themeSystem: "Системная",
    fontSize: "Размер текста",
    fontSizeHint: "Меняет базовый размер текста во всём приложении.",
    fontSizeValue: "{size} px",
    fontSizeNotSaved:
      "Размер текста не сохранён, при следующем запуске останется прежний",
    preferencesNotSaved:
      "Изменения оформления не сохранены, при следующем запуске останутся прежние настройки",
    themeNotSaved: "Тема не сохранена, при следующем запуске откроется прежняя",
    resourceColouring: "Цвет ресурсов",
    resourceColouringHint:
      "Цвет различает виды ресурсов и даёт каждому объекту постоянный оттенок. «Минимально» оставляет только значок.",
    pinnedServiceNotifications: "Уведомления о закреплённых сервисах",
    pinnedServiceNotificationsHint:
      "Сообщать, когда включённый Deployment, StatefulSet или DaemonSet меняется с исправного на сломанный. По умолчанию выключено.",
    searchPinnedServiceNotificationsWords:
      "закреплённые сервисы уведомления рабочий стол сломался pinned services alerts desktop broken notification",
    colouringFull: "Полностью",
    colouringFullHint: "Цветом и вид, и имя",
    colouringMinimal: "Минимально",
    colouringMinimalHint: "Вид показан значком, имя приглушено",
    colouringOff: "Выключен",
    colouringOffHint: "Без цвета в именах ресурсов",
    notTranslatedYet: "пока не переведён",
    version: "Версия",
    framework: "Фреймворк",
    updates: "Обновления",
    updateAvailable: "Доступна версия {version}",
    upToDate: "В ленте релизов нет версии новее",
    updateCheckFailed: "Не удалось проверить обновления",
    updatesNotChecked: "Обновления ещё не проверялись",
    updateHint: "После загрузки обновления приложение перезапустится.",
    downloadingUpdate: "Загрузка обновления",
    downloadingUpdateHint:
      "Приложение перезапустится автоматически, когда всё будет готово.",
    downloadAndInstall: "Загрузить и установить",
    updateFound: "Доступно обновление",
    updateReady: "Версия {version} готова к загрузке.",
    lastChecked: "Проверено в {time}.",
    noUpdates: "Обновлений нет",
    upToDateToast: "У вас последняя версия.",
    checkingUpdates: "Проверка…",
    checkForUpdates: "Проверить обновления",
    autoUpdates: "Автообновление",
    autoUpdatesHint: "Проверять при запуске и каждые 30 минут.",
    managedUpdates:
      "Эта сборка обновляется через пакетный менеджер, которым её поставили.",
    diagnosticsCopied: "Диагностика скопирована",
    diagnosticsReading: "Читаем, что приложение видит на этом компьютере…",
    diagnosticsUnread:
      "Не удалось прочитать, что приложение видит на этом компьютере.",
    copyDiagnostics: "Копировать диагностику",
    readDiagnosticsAgain: "Прочитать заново",
    diagnosticsReadAt: "Прочитано в {at}",
    diagnosticsReadAgainFailed:
      "Прочитать заново не удалось. На экране то, что прочитано в {at}.",
    keptTitle: "Хранится на этом компьютере",
    keepTimeline: "Сохранять историю изменений между запусками",
    keepTimelineHint:
      "Что видела страница «Изменения», по каждому кластеру, не дольше 7 дней: часы, когда приложение было закрыто, остаются пропуском. Значения ConfigMap и Secret и значения переменных окружения не сохраняются никогда.",
    keptSize: "{size}, {clusters}",
    keptNothing: "Пока ничего не сохранено.",
    keptOff:
      "Выключено: больше ничего не записывается; сохранённое остаётся, пока вы его не очистите.",
    keepNotChanged: "Сохранение не переключилось: {reason}",
    keptUnread: "Не удалось прочитать, что сохранено: {reason}",
    clearTimeline: "Очистить историю изменений",
    clearTimelineConfirm:
      "Забыть всё, что история изменений сохранила по всем кластерам, на диске и в этом сеансе?",
    timelineCleared: "История изменений очищена",
    timelineNotCleared: "Не удалось очистить историю изменений: {reason}",
    redactNamesAndPaths: "Скрывать имена и пути",
    hiddenFileNumber: "Файл {n} · Путь скрыт",
    localPathHidden: "Путь скрыт. Повторите проверку в диагностике.",
    pathProtectionUnavailable:
      "Rubick не смог определить домашнюю папку. Локальные пути скрыты.",
    retryPathProtection: "Повторить проверку путей",
    pathProtectionUnsaved:
      "Выбор действует сейчас. Не удалось сохранить его для следующего запуска.",
    redactEverywhere:
      "Действует на все пути с этого компьютера, которые показывает приложение, а не только на этот отчёт: домашняя папка выглядит как ~, имя пользователя как <user>.",
    diagnosticsAllClear:
      "В kubeconfig, настройках и плагинах, нужных вашим контекстам, проблем не найдено. Инструмент или каталог, помеченный ниже как не найденный, просто отсутствует: это не неисправность. Ниже окружение, которое видит приложение, когда запускает плагин аутентификации: оно не всегда совпадает с тем, что видит ваша оболочка.",
    searchPathBlock: {
      one: "Пути поиска · {n} каталог",
      few: "Пути поиска · {n} каталога",
      many: "Пути поиска · {n} каталогов",
      other: "Пути поиска · {n} каталога",
    },
    shellEnvImported:
      "Прочитано из {shell}, запущенного как интерактивный login-shell, как это делает терминал. Переменных изменено: {n}, удалено: {removed}. PATH объединён.",
    shellEnvTimedOut:
      "{shell} не напечатал своё окружение за {seconds} с, поэтому процесс остался с окружением, с которым был запущен, а PATH ниже составлен из известных каталогов. Обычная причина: медленный .zshrc или .bashrc.",
    shellEnvCouldNotStart:
      "{shell} не удалось запустить ({error}), поэтому процесс остался с окружением, с которым был запущен, а PATH ниже составлен из известных каталогов.",
    shellEnvNoAnswer:
      "{shell} завершился с кодом {exit}, не напечатав окружение, поэтому процесс остался с окружением, с которым был запущен, а PATH ниже составлен из известных каталогов.",
    shellFindingTitle:
      "Login-оболочка не ответила, поэтому путь поиска здесь только предположение",
    shellFindingConsequence:
      "Пока она не ответит, PATH состоит из известных каталогов без того, что добавляет ваш профиль, поэтому плагин или инструмент, помеченный ниже как отсутствующий, может быть установлен в каталоге, которого приложение не увидело.",
    shellEnvNotRecorded:
      "Приложение не записало, спрашивало ли оно login-оболочку, поэтому путь поиска ниже состоит только из известных каталогов, без того, что добавляет ваш профиль.",
    shellEnvNotAsked:
      "На этой платформе не спрашивается: Windows передаёт приложению окружение из системных настроек. Того, что задано только в профиле PowerShell, там нет.",
    notThere: "не существует",
    toolsBlock: "Инструменты · {found} из {total}",
    answeredNothing: "найден, но версию не сообщил",
    pluginsBlock: "Плагины · {n}",
    notFoundInline: "не найден",
    neededBy: "· нужен для {list}",
    contextsBlock: "Контексты · {n}",
    noneRead: "Ничего не прочитано.",
    contextCount: {
      one: "{n} контекст",
      few: "{n} контекста",
      many: "{n} контекстов",
      other: "{n} контекста",
    },
    noKubeconfigLoaded:
      "Пока ничего не загружено. Подключитесь к кластеру, и здесь появится имя файла.",
    applicationBlock: "Приложение",
    connectionsBlock: "Подключения · {n}",
    noConnectionsYet: "Подключений ещё не было.",
    pathDirect: "Напрямую",
    pathProxy: "kubectl proxy",
    pathOk: "подключились",
    pathProxyOk: "подключились на порту {port} ({kubectl})",
    pathNotTried: "не пробовали",
    pathNoKubectl: "kubectl нет в пути поиска",
    appVersion: "Версия {version}",
    logsTo: "Логи: {destination}",
    logsNowhere:
      "В этот запуск файла логов нет, так что отправить нечего. Окно не смогло создать папку, в которую пишет.",
    logsMoreDetail: "Запустите с RUST_LOG=debug, чтобы логи стали подробнее.",
    readingFile: "Чтение файла…",
    bindingUnread:
      "Не удалось прочитать, какой профиль использует этот контекст.",
    profilesUnread: "Не удалось прочитать список профилей.",
    contextsUnread: "Не удалось прочитать контексты из kubeconfig.",
    bindingsUnread:
      "Не удалось прочитать, какие профили у контекстов, поэтому в строках они не показаны.",
    toolPathsUnread:
      "Не удалось прочитать сохранённые пути к утилитам, поэтому поля закрыты: так мы не затрём их.",
    notRead: "не прочитано",
    kubeconfigUnreadable: "Не удалось прочитать kubeconfig.",
    deleteProfileTitle: "Удалить профиль {name}?",
    deleteProfileBody:
      "Контексты, привязанные к нему, вернутся к входу по умолчанию.",
    contexts: "Контексты",
    searchFiltersList: "всего {n}; поиск фильтрует этот список",
    kubeconfigFile: "Файл kubeconfig",
    browseKubeconfig: "Выбрать файл kubeconfig",
    kubeconfigCarriageReturn:
      "В имени файла есть символ возврата каретки. Нажмите «{browse}», чтобы сохранить точное имя.",
    noKubeconfig: "kubeconfig не найден",
    fileNotThere: "этого файла нет",
    fileNotChecked: "не удалось проверить файл",
    useDefaultLookup: "Искать по умолчанию",
    useAnotherFile: "Указать другой файл",
    kubeconfigFilesTitle: "Файлы kubeconfig",
    addKubeconfigFile: "Добавить файл",
    removeKubeconfigFile: "Перестать читать этот файл",
    chooseKubeconfigFiles: "Выбрать файлы",
    chooseKubeconfigFilesHint:
      "Rubick будет читать только отмеченные файлы в указанном порядке. Сами файлы на диске останутся без изменений.",
    kubeconfigPinsChanged:
      "Список файлов kubeconfig изменился. Перед сохранением проверьте новый список.",
    mergedFirstWins:
      "объединяются в этом порядке: контекст остаётся за первым файлом, который его назвал",
    manageToolPaths: "настроить пути к утилитам",
    helmOnlyForHelmPage:
      "Helm нужен только для страницы Helm; здесь он ни на что не влияет.",
    cloudProfiles: "Облачные профили",
    foundInline: "найден",
    notFound: "Не найден",
    checking: "Проверка",
    available: "Доступен",
    vendorProfile: "профиль {vendor}",
    binaryNotOnPath:
      "не найден в PATH, который видит это приложение, поэтому подключение не удастся. Установите его или добавьте его каталог в этот PATH и перезапустите приложение.",
    toolPathsSaveFailed: "Не удалось сохранить пути к утилитам",
    kubectlPathNote:
      "Его каталог добавляется в PATH, когда приложение запускает плагин аутентификации. Так находятся плагины kubectl вроде oidc-login.",
    helmPathNote:
      "Его использует только страница Helm. Для подключения к кластеру он не нужен.",
    toolPathsIntro:
      "Где лежат эти бинарники, если они не там, где приложение их ищет. Оставьте поле пустым, чтобы снова искать в PATH.",
    recheckTool: "Проверить {tool} снова",
    toolPathPlaceholder: "/path/to/{tool} или оставьте пустым для автопоиска",
    browseForBinary: "Выбрать бинарник {tool}",
    selectBinaryTitle: "Выберите бинарник {tool}",
    cloudProfilesIntro:
      "Именованные учётные данные для GKE и AKS. Контекст без профиля аутентифицируется так, как это по умолчанию делает его плагин.",
    bindingSaved: "Привязка контекста сохранена",
    bindingRemoved: "Привязка контекста удалена",
    gcpProfile: "Профиль GCP",
    azureProfile: "Профиль Azure",
    useAdc: "Использовать Application Default Credentials",
    useDefaultAzLogin: "Использовать az login по умолчанию",
    profileForContext: "Профиль для этого контекста",
    loading: "Загрузка…",
    edit: "Изменить",
    testNamed: "Проверить {name}",
    deleteNamed: "Удалить {name}",
    gcpProfileSaved: "Профиль GCP сохранён",
    gcpProfileDeleted: "Профиль GCP удалён",
    azureProfileSaved: "Профиль Azure сохранён",
    azureProfileDeleted: "Профиль Azure удалён",
    success: "Успешно",
    failed: "Не удалось",
    addProfile: "Добавить профиль",
    serviceAccount: "сервисный аккаунт",
    tenantDetail: "тенант {id}…",
    editGcpProfile: "Изменить профиль GCP",
    createGcpProfile: "Создать профиль GCP",
    editAzureProfile: "Изменить профиль Azure",
    createAzureProfile: "Создать профиль Azure",
    gcpProfileDialogHint: "Настройки аутентификации для кластеров GKE",
    azureProfileDialogHint: "Настройки аутентификации для кластеров AKS",
    profileName: "Имя профиля",
    profileNamePlaceholder: "например, production, personal",
    descriptionOptional: "Описание (необязательно)",
    gcpDescriptionPlaceholder: "например, боевые кластеры GKE",
    azureDescriptionPlaceholder: "например, боевые кластеры AKS",
    serviceAccountKeyPath: "Путь к ключу сервисного аккаунта (необязательно)",
    adcPlaceholder: "Оставьте пустым, чтобы использовать ADC",
    browseServiceAccountKey: "Выбрать ключ сервисного аккаунта",
    adcHint:
      "Если не задан, используются Application Default Credentials (gcloud auth).",
    defaultProject: "Проект по умолчанию (необязательно)",
    gcpProjectPlaceholder: "ID проекта GCP",
    preferNativeAuth: "Предпочитать нативную аутентификацию SDK",
    tenantId: "Tenant ID (необязательно)",
    tenantIdPlaceholder: "Tenant ID в Azure AD",
    defaultSubscription: "Подписка по умолчанию (необязательно)",
    subscriptionPlaceholder: "ID подписки Azure",
    useCliFallback: "Использовать запасной вариант через CLI",
    language: "Язык",
    languageHint:
      "Язык интерфейса. Имена и статусы Kubernetes остаются такими, как их пишет кластер.",
    systemLanguage: "Как в системе",
  },
  lineage: {
    label: "Владельцы",
    ownerGone: "{kind} {name} (удалён)",
    ownerUnread: "{kind} {name} (не прочитан)",
    kindNotServed: "{kind} (здесь не обслуживается)",
    several: "несколько владельцев",
    tooDeep: "выше есть ещё владельцы",
  },
  owns: {
    tab: "Зависимые",
    none: "Среди прочитанных видов ресурсов ничем не владеет.",
    notController: "владелец, но не контроллер",
    expand: "Показать, чем владеет {name}",
    collapse: "Скрыть, чем владеет {name}",
    failed: "Не удалось прочитать, чем он владеет.",
    groupUnread: "discovery не ответил",
    syncing: "ещё читается",
    queued: "ждёт очереди: слишком много видов для слежения сразу",
    range: "с {from} по {to} из {total}",
    previousPage: "Предыдущая страница",
    nextPage: "Следующая страница",
    stale: "устарело с {since}",
    refused: "отказано",
    partial: "прочитано только в {namespaces}",
    readFailed: "ошибка",
    unlistable: "нельзя получить списком",
    unwatchable: "нельзя следить",
    skipped: "пропущено",
  },
  cascade: {
    working: "Выясняю, что удалится вместе с ним…",
    notKnownYet:
      "Что удалится вместе с ним, пока неизвестно: приложение ещё читает кластер.",
    readHere:
      "Прочитаны только в {namespace}, где и находится всё, чем он владеет:",
    takes: "Удалит также:",
    nothing: "Среди прочитанных видов ресурсов больше ничего не удалится.",
    possibly: "И, возможно, объекты тех видов, которые не удалось прочитать:",
    possiblyInPart:
      "И, возможно, объекты тех видов, которые удалось прочитать только частично:",
    failed: "Не удалось выяснить, что удалится вместе с ним. {error}",
    objectsGo: "Вместе с ним удалятся все {kind} в кластере:",
    objectsNone:
      "Ни одного {kind} в кластере нет, поэтому вместе с ним ничего не удалится.",
    openList: "Открыть их список",
    inside: "Вместе с ним удалится всё, что внутри:",
    insideNothing: "Среди прочитанных видов ресурсов внутри ничего нет.",
    holdsUnread:
      "Вместе с ним удалится всё, что он содержит, а что именно, прочитать не удалось.",
    dependentsWorking: "Ищу, что ещё ссылается на него…",
    dependents: {
      one: "Останется и продолжит ссылаться на него:",
      few: "Останутся и продолжат ссылаться на него:",
      many: "Останутся и продолжат ссылаться на него:",
      other: "Останутся и продолжат ссылаться на него:",
    },
    dependentsFailed: "Не удалось проверить, что ссылается на него. {error}",
    dependentsUnread: "Не проверено, ссылаются ли на него {kinds}.",
  },
  attached: {
    openedFrom: "Открыто из {object}, который относится сюда.",
    replicaSetsListedHere:
      "У ReplicaSet нет своего списка, поэтому открыт список Deployment. Каждый ReplicaSet есть на вкладке «{tab}» того Deployment, которому он принадлежит.",
    gatewayClassesListedHere:
      "У GatewayClass нет своего списка, поэтому открыт список Gateway. Каждый Gateway называет свой GatewayClass в столбце «{column}».",
    openOwn: "Открыть его отдельно",
    targetMissing: "Не открыто на цели: {kind} {name} не существует.",
    targetUnread:
      "Не открыто на цели: не удалось прочитать {kind} {name}. {error}",
    targetContested:
      "Не открыто на цели: на {kind} {name} нацелено больше одного автоскейлера, и они спорят за него.",
    siblingsUnread:
      "Не открыто на цели: не удалось проверить, не нацелен ли на {kind} {name} ещё один автоскейлер.",
    noService:
      "Service с именем {name} здесь нет, так что эти endpoints держит только тот, кто их записал.",
    noOwner: "Эту ревизию не держит ни один контроллер.",
    involvedGone: "{kind} {name}, о котором это событие, больше не существует.",
    involvedReplaced:
      "Не открыто на {kind} {name}: это событие о прежнем объекте {kind} с этим именем, а сейчас под ним другой объект.",
  },
  apiResources: {
    description:
      "Все виды ресурсов, которые обслуживает этот кластер, по группам API. Каждый открывает свой список.",
    filter: "Фильтр видов",
    core: "core",
    namespaced: "в пространстве имён",
    clusterWide: "на весь кластер",
    notListable: "нельзя получить списком",
    groupUnread:
      "Discovery не ответил по этой группе, поэтому её виды ресурсов показать нельзя.",
    noMatch: "Ни один обслуживаемый вид ресурсов не подходит под {filter}.",
    servesNothing:
      "Кластер ответил, но не отдаёт ни одного типа, который приложение умеет перечислить.",
    noMatchAnswered:
      "Ни один вид ресурсов в ответивших группах не подходит под {filter}. Группы ниже не ответили.",
    unreadTitle: "Не удалось прочитать, что обслуживает этот кластер",
    notConnected: "Подключитесь к кластеру, чтобы увидеть, что он обслуживает.",
  },
  myAccess: {
    title: "Что вам разрешено",
    description:
      "Правила, которые кластер считает действующими для вас, включая ClusterRoleBinding. В терминале {command} покажет тот же список.",
    perNamespace:
      "Права выдаются по пространствам имён, поэтому одного ответа для всех нет. Выберите пространство имён, и страница ответит для него.",
    couldNotAsk:
      "Не удалось спросить у кластера, что вам разрешено в {namespace}.",
    incomplete:
      "Кластер сообщает, что список неполный: один из авторизаторов не умеет перечислять свои правила, так что вам может быть разрешено больше.",
    evaluationError: "Кластер сообщил об ошибке при составлении этого списка:",
    rulesIn: "В {namespace}",
    none: "Кластер не перечисляет для вас здесь ни одного правила.",
    noneListed: "Правил не перечислено, и список неполный.",
    caveat:
      "Запрос, разрешённый этими правилами, всё ещё могут отклонить контроллеры допуска.",
  },
  rbac: {
    anyName: "любые",
    noRules: "Ничего не разрешает: правил нет.",
    noSubjects: "Никого не связывает: субъектов нет.",
    wildcard: "* подходит под любое значение",
    escalates: "даёт больше, чем названо",
    escalationNote:
      "Отмеченные глаголы дают больше, чем написано в правиле: bind и escalate позволяют выдавать роли шире ваших, impersonate позволяет действовать от чужого имени, а * означает любой глагол: эти три там, где они действуют, и чтение всех токенов на secrets.",
    mayDo: "Что ему разрешено",
    boundTo: "Кому выдана",
    inNamespace: "в {namespace}",
    clusterWide: "во всём кластере",
    throughGroup: "через {group}",
    broadGrants: {
      one: "Ещё {n} привязка выдаёт это каждому ServiceAccount или всем вошедшим",
      few: "Ещё {n} привязки выдают это каждому ServiceAccount или всем вошедшим",
      many: "Ещё {n} привязок выдают это каждому ServiceAccount или всем вошедшим",
      other:
        "Ещё {n} привязок выдают это каждому ServiceAccount или всем вошедшим",
    },
    roleMissing:
      "{kind} {name} не существует, поэтому эта привязка ничего не выдаёт.",
    couldNotReadRole:
      "Не удалось прочитать {kind} {name}, поэтому неизвестно, что выдаёт эта привязка.",
    couldNotReadClusterWide: "Не удалось прочитать {label} по всему кластеру.",
    noGrants:
      "Ни один ClusterRoleBinding и ни один RoleBinding в {namespace} ничего ему не выдают.",
    noneFoundUnread: "Ничего не найдено, но прочитать удалось не все привязки.",
    notEverythingRead:
      "Прочитать удалось не все привязки, так что их может быть больше.",
    otherNamespaces:
      "RoleBinding в других пространствах имён не читались. Такой может выдать ему права в своём пространстве имён.",
    notBoundRole: "Ни один RoleBinding в {namespace} её не выдаёт.",
    notBoundClusterRole:
      "Ни один ClusterRoleBinding и ни один RoleBinding её не выдают.",
    notBoundClusterRoleIn:
      "Ни один ClusterRoleBinding и ни один RoleBinding в {namespaces} её не выдают.",
    notNamed:
      "Ни один прочитанный здесь ClusterRoleBinding или RoleBinding её не называет.",
    aggregatedInto: {
      one: "Её правила агрегированы в {n} ClusterRole. Они есть у каждого, кому выдана та роль.",
      few: "Её правила агрегированы в {n} ClusterRole. Они есть у каждого, кому выдана одна из них.",
      many: "Её правила агрегированы в {n} ClusterRole. Они есть у каждого, кому выдана одна из них.",
      other:
        "Её правила агрегированы в {n} ClusterRole. Они есть у каждого, кому выдана одна из них.",
    },
    aggregatorUnbound: "Ни одна прочитанная здесь привязка её не выдаёт.",
    couldNotReadAggregation:
      "Не удалось прочитать ClusterRole, поэтому неизвестно, агрегирует ли правила этой роли другая.",
    aggregationUnevaluated:
      "Не удалось вычислить правило агрегации у: {roles}. Каждая может включать и правила этой роли.",
    readOnlyIn:
      "RoleBinding прочитаны только в {namespaces}. Остальные пространства имён не просматривались.",
  },
  empty: {
    incompleteReply: "Ответ приложения получен не полностью.",
    addressMissing: "По этому адресу ничего нет",
    addressMissingBody:
      "Страницы {path} в Rubick нет. Возможно, ссылка осталась от старой версии или в ней опечатка.",
    toOverview: "Обзор кластера",
    toClusters: "Все кластеры",
    clusterMissing: "Кластера {cluster} нет в kubeconfig",
    clusterMissingBody:
      "Ссылка ведёт в кластер, которого нет в этом kubeconfig. Откройте один из тех, что в нём есть.",
    clusterMissingTabBody:
      "Вкладка открыта в кластере, которого нет в kubeconfig. Откройте один из тех, что в нём есть, или закройте вкладку.",
    kubeconfigUnread: "Не удалось прочитать kubeconfig",
    kubeconfigUnreadBody:
      "Поэтому неизвестно, есть ли в нём {cluster}. {error}",
    notServed: "Этот кластер не обслуживает {resource}",
    notServedBody:
      "В его API discovery нет вида ресурсов с таким именем. Возможно, в адресе опечатка, или то, что добавляет этот вид, в кластере не установлено.",
    discoveryUnread: "Не удалось понять, обслуживает ли кластер {resource}",
    discoveryUnreadBody: "Discovery его API-группы не ответил. {error}",
    notListable: "{resource} нельзя получить списком",
    notListableBody:
      "Кластер обслуживает этот вид ресурсов, но без глагола list. Каждый объект открывается из любого места, которое на него ссылается.",
    objectUnread: "Не удалось прочитать этот объект",
    objectMissing: "{kind} с именем {name} нет",
    objectMissingBody:
      "Кластер обслуживает этот вид ресурсов и ответил, что такого объекта нет.",
    noExternalSecretProducer:
      "Ни один ExternalSecret не указывает на этот Secret.",
    missingSecretProducerFor: "Отсутствующий Secret {name}",
    externalSecretProducerUnread:
      "Не удалось прочитать производителя ExternalSecret: {error}",
    externalSecretProducerUnknown:
      "Неизвестно, создаёт ли ExternalSecret этот Secret: оператор не ответил при проверке.",
    readingExternalSecretProducers: "Читаем производителей ExternalSecret…",
    externalSecretNotReady: "ExternalSecret ещё не Ready",
    externalSecretReady: "ExternalSecret готов",
    externalSecretsCouldNotRead:
      "Не удалось прочитать ресурсы External Secrets: {error}",
    externalSecretsCouldNotReadTitle: "Не удалось прочитать External Secrets",
    externalSecretsCouldNotReadBody:
      "Каждая строка на этой странице берётся из объектов External Secrets в этом API-сервере, а этот запрос не удался, поэтому список был бы догадкой, а не ответом.",
    readingExternalSecrets: "Читаем External Secrets…",
    kedaCouldNotReadTitle: "Не удалось прочитать KEDA",
    kedaCouldNotReadBody:
      "Объекты KEDA не удалось прочитать, поэтому страница оставляет ответ неизвестным, а не называет его пустым.",
    readingKeda: "Читаем KEDA…",
    readingScaler: "Читаем scaler…",
    kedaScalerFailed: "KEDA сообщает об ошибке scaler",
    scalerCouldNotRead: "Не удалось прочитать scaler",
    noScalers:
      "Среди проверенных интеграций scaler для этой нагрузки не найден.",
    printedMore: "Показаны первые {count}. В кластере есть ещё.",
    showMore: "Показать ещё",
    showLess: "Свернуть",
    saysNothing: "эта политика не ограничивает",
    notRestricted: "не ограничивает",
    doesNotRestrict:
      "Не ограничивает {direction}: в policyTypes указан только {types}.",
    podsMatching: {
      one: "{n} под",
      few: "{n} пода",
      many: "{n} подов",
      other: "{n} пода",
    },
    noPodMatches: "ни один под не подходит",
    inNamespacesCount: {
      one: "в {n} пространстве имён",
      few: "в {n} пространствах имён",
      many: "в {n} пространствах имён",
      other: "в {n} пространствах имён",
    },
    peerPodsNotRead: "поды не прочитаны",
    peerCannotEvaluate: "вычислить нельзя",
    deniesAll: "запрещает всё",
    allowsAll: "разрешает всё",
    podsNotRead: "поды не прочитаны",
    selectsNoPods: "ни одного пода",
    policyRestrictsNothing: "Эта политика ничего не ограничивает",
    policyNoPodCarries:
      "NetworkPolicy действует только на выбранные ею поды, а ни у одного пода в {namespace} нет метки {selector}.",
    everyPodHere: "каждый под здесь",
    noSelectorOnPolicy: "селектора нет",
    everyPodThere: "любой под",
    fromAnywhere: "откуда угодно",
    toAnywhere: "куда угодно",
    podsInNamespaces: "{pods} в {namespaces}",
    inThisNamespace: "этом пространстве имён",
    inEveryNamespace: "любом пространстве имён",
    exceptRanges: "кроме {ranges}",
    everyPortOf: "любой порт {protocol}",
    governsNeither:
      "Политика не называет ни одного направления, поэтому ни на что не действует.",
    podsUnread:
      "Поды этой нагрузки не прочитаны, так что отсюда не видно, есть они или нет: {reason}",
    idleNothingToRead: "Ни один под не работает, поэтому читать нечего.",
    noPodsToStream: "Пока нет подов, которые можно читать.",
    podListUnread: "список подов не прочитан",
    everyLaneHidden: "Все поды скрыты.",
    noStoriesInWindow:
      "В {scope} за {range} ничего не происходило. Чтение вернулось без событий.",
    noStoriesInWindowCapped: {
      one: "Ни одной истории в {scope} за {range} среди {n} последнего прочитанного события. Всё, что старше, в этот ответ не попало.",
      few: "Ни одной истории в {scope} за {range} среди {n} последних прочитанных событий. Всё, что старше, в этот ответ не попало.",
      many: "Ни одной истории в {scope} за {range} среди {n} последних прочитанных событий. Всё, что старше, в этот ответ не попало.",
      other:
        "Ни одной истории в {scope} за {range} среди {n} последних прочитанных событий. Всё, что старше, в этот ответ не попало.",
    },
    eventsRefused: "Не удалось прочитать события в {scope}:",
    noStoriesMatch: "Ни одна история в {scope} не подходит под «{query}».",
    noEventsMatchInWindow: {
      one: "Среди последнего {n} события в {scope} по запросу «{query}» ничего нет. Более старые не читались: увеличьте лимит, чтобы искать глубже.",
      few: "Среди последних {n} событий в {scope} по запросу «{query}» ничего нет. Более старые не читались: увеличьте лимит, чтобы искать глубже.",
      many: "Среди последних {n} событий в {scope} по запросу «{query}» ничего нет. Более старые не читались: увеличьте лимит, чтобы искать глубже.",
      other:
        "Среди последних {n} событий в {scope} по запросу «{query}» ничего нет. Более старые не читались: увеличьте лимит, чтобы искать глубже.",
    },
    kindCouldNotRead: "Не удалось прочитать этот объект ({kind})",
    moreFieldsInYaml: {
      one: "Ещё {n} поле, на вкладке YAML",
      few: "Ещё {n} поля, на вкладке YAML",
      many: "Ещё {n} полей, на вкладке YAML",
      other: "Ещё {n} поля, на вкладке YAML",
    },
    goneMark: "удалён",
    goneTitle: "Объекта {kind} больше нет.",
    absentTitle: "Объекта {kind} с таким именем нет.",
    goneReplacedBy:
      "Им владел {kind} {owner}, он и создаёт замену: откройте его, чтобы найти то, что работает сейчас.",
    goneOwnedBy: "Им владел {kind} {owner}.",
    goneThroughReplicaSet:
      "Им владел Deployment {deployment} через ReplicaSet {replicaSet}, который и создаёт замену: откройте его, чтобы найти то, что работает сейчас.",
    goneRolledTo:
      "Им владел Deployment {deployment} через ReplicaSet {replicaSet}, теперь масштабированный до 0. Сейчас работает то, что создал ReplicaSet {current}.",
    goneRolledOn:
      "Им владел Deployment {deployment} через ReplicaSet {replicaSet}, теперь масштабированный до 0: откройте Deployment, чтобы найти то, что работает сейчас.",
    goneScaledDown:
      "Им владел {kind} {owner}, но он масштабирован до 0, поэтому замены не будет.",
    goneUnowned: "Владельца у него не было, поэтому замены не будет.",
    expandRepeats: "Развернуть повторы: {count}",
    anEmptySpec: "Пустой spec",
    nothingConfigured: "Ничего не настроено",
    emptyParens: "(пусто)",
    noRevision: "ревизии нет",
    fluxNotReconciledYet: "ещё не сверялся",
    fluxFrozenSource: "заморожен · источник не отвечает",
    fluxWaitingDependency: "ждёт зависимость",
    fluxFetchStale: "загрузка не идёт · артефакт устарел",
    fluxNeverFetched: "ни разу не загружался",
    fluxNotFetchedYet: "ещё не загружался",
    fluxFetchedUnused: "загружен · никем не используется",
    fluxFetched: "загружен",
    fluxOciAddress: "адрес OCI",
    fluxSourceStatic: "адрес OCI · загружать нечего",
    fluxSourceStaticUnused: "адрес OCI · никем не используется",
    fluxStaticNotFetched: "не загружается: репозиторий OCI здесь только адрес",
    fluxSaidNothingMore: "Контроллер не назвал причину.",
    notBoundYet: "не привязан",
    spotReclaim:
      "Облако может забрать этот узел в любой момент. Если поды уходят отсюда, так и задумано, это не сбой.",
    emptySpec: "Пустая спецификация",
    hideLineDetail: "Скрыть подробности строки",
    showLineDetail: "Показать подробности строки",
    collapseRepeats: "Свернуть повторы",
    watchingFromNow:
      "Наблюдаем с {time}: metrics-server истории не хранит, поэтому линия начинается там и растёт вправо.",
    noLimitSet:
      "Предел не задан: шкала показывает израсходованное, и ничто не мешает занять всё, что есть у узла.",
    noRulesRoutesNothing:
      "Правил нет, поэтому этот Ingress ничего не маршрутизирует.",
    noContainerToAttach:
      "Нет запущенного контейнера, к которому можно подключиться",
    whichFailedTimes: {
      one: "он падал {n} раз",
      few: "он падал {n} раза",
      many: "он падал {n} раз",
      other: "он падал {n} раза",
    },
    whichExited: "он завершился с кодом {code}",
    whichHasNotFinished: "он не завершился",
    podStoppedInInit:
      "Под ещё в инициализации и застрял на {container}: {failure}.",
    podFailedInInit:
      "Под в состоянии {status}: он остановился в инициализации на {container}, {failure}. Ни один его контейнер не работает и больше не запустится.",
    podFailedNoneRunning:
      "Под в состоянии {status}: ни один его контейнер не работает и больше не запустится.",
    haveNotStarted: {
      one: "{names} не запустился.",
      few: "{names} не запустились.",
      many: "{names} не запустились.",
      other: "{names} не запустились.",
    },
    initContainersAlreadyExited: {
      one: "{names}: {n} отработавший init-контейнер уже завершился.",
      few: "{names}: {n} отработавших init-контейнера уже завершились.",
      many: "{names}: {n} отработавших init-контейнеров уже завершились.",
      other: "{names}: {n} отработавших init-контейнера уже завершились.",
    },
    shellNeedsLiveProcess: "Оболочке нужен живой процесс на том конце.",
    everyContainerExited:
      "Все контейнеры этого пода завершились; последним был {container}{when}.",
    shellNeedsLiveProcessNoneLeft:
      "Оболочке нужен живой процесс на том конце, а у этого пода не осталось ни одного. Здесь есть только то, что они успели напечатать.",
    containerHasNotStarted: "{container} не запустился.",
    containerHeldAt:
      "{container} не запустился: kubelet держит его на {reason}.",
    podIsStatusNoneRunning:
      "Под сейчас {status}, и ни один его контейнер не работает.",
    overPlainHttp: "{n} по обычному HTTP",
    rulesOfEqualOrder: "правила с одинаковым порядком",
    membersDisagree: "участники расходятся",
    sharedAcrossNamespaces: "общий для нескольких пространств имён",
    readingWhatConnects: "Читаем, что с этим связано…",
    couldNotReadFlux: "Не удалось прочитать, что согласует Flux",
    couldNotReadFluxBody:
      "Всё на этой странице берётся из собственных объектов Flux в этом API-сервере, а запрос не прошёл, поэтому список здесь был бы догадкой, а не ответом.",
    fluxPageDescription:
      "Что Flux применяет, откуда он это применяет и где эти две вещи разошлись.",
    readingWhatFluxApplies: "Читаем, что применяет Flux…",
    fluxApplyingNothing: "Flux здесь установлен и ничего не применяет.",
    fluxNoReconcilers:
      "В этом кластере нет ни одного Kustomization и ни одного HelmRelease, поэтому его контроллерам нечего применять.",
    noReconcilerMatches: "Ни один реконсилятор здесь этому не соответствует.",
    fetchFailingLower: "загрузка не удаётся",
    fetchedLower: "загружено",
    nothingToApplyFrom: "нечего применять",
    sourceHasRevision: "у источника {revision}",
    neverApplied: "ни разу не применялось",
    appliedRevision: "применено {revision}",
    nothingApplied: "ничего не применено",
    suspendedLower: "приостановлено",
    heldInHelmStorage: "хранится в собственном хранилище Helm",
    fromRevision: "из {revision}",
    nothingAppliedYet: "пока ничего не применено",
    aHelmRelease: "релиз Helm",
    dependsOn: "зависит от {list}",
    fluxSuspendedTitle: "Приостановлено: не согласуется и не падает",
    fluxSuspendedTitleAgo:
      "Приостановлено {age} назад: не согласуется и не падает",
    fluxSuspendedWasReady:
      "Приостановленный {kind} сохраняет условие Ready с последнего запуска, поэтому в любом списке, включая собственный список Flux, он выглядит здоровым. В последний раз он применил {revision}; всё, что закоммичено после, сюда не попало.",
    fluxSuspendedNeverRan:
      "Он был приостановлен до первого согласования, поэтому ничего из описанного в нём так и не применилось.",
    fluxFrozenTitle:
      "Его источник перестал загружаться; всё под ним заморожено на {revision}",
    fluxFrozenHelm:
      "Релиз установлен и здоров, но из версии чарта, которую источник больше не может обновить.",
    fluxFrozenObjects: {
      one: "{n} объект применён и здоров, но из ревизии, которую источник больше не может обновить.",
      few: "{n} объекта применены и здоровы, но из ревизии, которую источник больше не может обновить.",
      many: "{n} объектов применены и здоровы, но из ревизии, которую источник больше не может обновить.",
      other:
        "{n} объектов применены и здоровы, но из ревизии, которую источник больше не может обновить.",
    },
    fluxFrozenExceptPre: "Ничто здесь не говорит «failed», кроме",
    fluxFrozenExceptPost: ", и каждый реконсилятор под ним выглядит нормально.",
    fluxSourceMissing: "Источника, который он называет, нет в этом кластере",
    fluxSourceStoppedNeverApplied:
      "Его источник перестал загружаться, а сам он так ничего и не применил",
    fluxSourceNeverFetched:
      "Его источник ни разу не загружался, поэтому сам он ничего не применил",
    fluxNotReconciling: "Не согласуется",
    fluxNotReconcilingReason: "Не согласуется: {reason}",
    fluxStalledTitle: "Остановлено: попытки прекращены и сами не возобновятся",
    fluxStalledNote:
      "Flux сдаётся, когда исчерпан бюджет попыток. Ничего не изменится, пока не изменится spec.",
    fluxBlockingTitle: {
      one: "{list} ждёт этот",
      few: "{list} ждут этот",
      many: "{list} ждут этот",
      other: "{list} ждут этот",
    },
    fluxBlockingDeclares: {
      one: "объявляет",
      few: "оба объявляют",
      many: "оба объявляют",
      other: "оба объявляют",
    },
    fluxBlockingTail: {
      one: ", поэтому и он не согласовался. Если починить этот, освободится и он.",
      few: ", поэтому ни один из них не согласовался. Если починить этот, освободятся и они.",
      many: ", поэтому ни один из них не согласовался. Если починить этот, освободятся и они.",
      other:
        ", поэтому ни один из них не согласовался. Если починить этот, освободятся и они.",
    },
    fluxWaitingOn: "Ждёт {name}, который не готов",
    fluxWaitingSays: "сообщает:",
    fluxWaitingTail:
      ". Здесь всё в порядке, и ничего не сдвинется, пока не сдвинется то.",
    fluxWaitingQueue:
      "Здесь всё в порядке; он стоит в очереди за тем, что не в порядке.",
    readingSources: "Читаем источники…",
    fluxNoSources:
      "Объектов-источников нет. Ничего не загружается, значит и применять нечего.",
    fluxSourcesUnread:
      "Источников тех видов, что удалось прочитать, нет. Виды выше перечислить не удалось, поэтому что загружает этот кластер, здесь неизвестно.",
    fluxReconcilersUnread:
      "Kustomization нет, а HelmRelease перечислить не удалось, поэтому применяет ли Flux что-нибудь, здесь неизвестно.",
    fluxUnreadNote:
      "Всё ниже, что ссылается на один из них, показано как непрочитанное, а не как отсутствующее.",
    fluxSourcesDescription:
      "Источник загружается один раз, и его применяет всё, что на него ссылается. Это та половина Flux, которая ломается тихо: если источник перестал загружаться, каждый реконсилятор под ним продолжает показывать последнюю ревизию, которую успел применить.",
    noUrlDeclared: "URL не задан",
    nothingLower: "ничего",
    fluxFetchStopped:
      "Он перестал загружаться, и работает то, что было загружено раньше",
    fluxFetchNever:
      "Он ни разу не загружался, поэтому под ним ничего и не применялось",
    fluxSourceUnusedTitle: "Этот источник никто не применяет",
    fluxSourceUnusedBody:
      "Он загружается по расписанию, но на него не ссылается ни один Kustomization или HelmRelease, то есть это конфигурация, которая ничего не делает. Больше нигде в приложении об этом не узнать.",
    fluxFrozenStillApplying: {
      one: "всё ещё применяет {revision}{fetched} и при этом сообщает Ready.",
      few: "всё ещё применяют {revision}{fetched} и при этом сообщают Ready.",
      many: "всё ещё применяют {revision}{fetched} и при этом сообщают Ready.",
      other: "всё ещё применяют {revision}{fetched} и при этом сообщают Ready.",
    },
    fluxFetchedAgo: ", загружено {age} назад",
    fluxFrozenNothingToApply: {
      one: "нечего применять.",
      few: "нечего применять.",
      many: "нечего применять.",
      other: "нечего применять.",
    },
    fluxSourceUnaffected:
      "На этот источник никто не ссылается, поэтому ничего не затронуто.",
    fluxFrozenUnread:
      "HelmRelease перечислить не удалось, поэтому собранные из этого источника здесь не учтены.",
    fluxHelmReleasesNotRead: "HelmRelease не прочитаны",
    readingFluxWorkloads: "Читаем собственные нагрузки Flux…",
    fluxWorkloadsTitle: "Собственные нагрузки Flux",
    fluxWorkloadsDescription:
      "По контроллеру на каждый вид объектов, у каждого свои логи, и именно там диагностируется проблема Flux, которую эта страница не видит. Дашборда у Flux нет, так что идти больше некуда.",
    fluxNoControllersPre: "В этом кластере нет ничего с меткой",
    fluxNoControllersPost:
      ", поэтому собственные нагрузки Flux найти не удалось. Его объекты по-прежнему читаются из API-сервера, но раз ни один контроллер не запущен, ни с одним из них ничего не происходит.",
    allHosts: "Все хосты",
    noClassNoDefault: "не указан, а класса по умолчанию нет",
    nothingServesClass: "{name}: IngressClass с таким именем нет",
    classByAnnotation:
      "{name}: по аннотации kubernetes.io/ingress.class, IngressClass с таким именем нет",
    noneTrafficUnencrypted: "нет: трафик не шифруется",
    catchAllCertificate: "универсальный сертификат",
    ingressDefaultBackendOnly:
      "Правил нет, поэтому каждый запрос, дошедший до этого балансировщика, идёт в бэкенд по умолчанию:",
    ingressNoRulesNoDefault:
      "Ни правил, ни бэкенда по умолчанию нет, поэтому этот Ingress ничего не маршрутизирует.",
    noTlsConfigured: "TLS не настроен: этот Ingress отдаёт обычный HTTP.",
    autoGenerated: "(создан автоматически)",
    catchAllAppliesToRest:
      "универсальный · действует для всех хостов, которых нет в списке",
    noHosts: "хостов нет",
    pageFailedToRender:
      "Страницу не удалось отрисовать. Можно перезагрузить её или вернуться на главную.",
    readingRepositories: "Читаем репозитории…",
    noRepositoriesConfigured:
      "Репозитории не настроены. Добавьте хотя бы один, чтобы искать чарты.",
    resourceNotFoundInCluster: "Ресурс не найден в кластере",
    supersededByRevision:
      "Заменена ревизией {revision}. Deployment держит эту на нуле, чтобы откат сразу вернул её.",
    deploymentScaledToZeroNote:
      "Deployment масштабирован до нуля, поэтому его текущая ревизия не запускает подов.",
    noDeploymentRollingOut:
      "ничего: эту ревизию не разворачивает ни один Deployment",
    currentRevisionLower: "текущая ревизия",
    supersededLower: "заменена",
    revisionCurrentWord: "текущая",
    noCertificateObjectAnywhere:
      "Ни в одном пространстве имён нет объекта Certificate, и ни у одного Ingress нет аннотации {annotation}, которая создала бы его.",
    noIngressMountsSecret:
      "Ни один Ingress в {namespace} не монтирует {secret}.",
    servingNotChecked:
      "Что отдаёт этот сертификат, не проверено: список Ingress получить не удалось.",
    servingUnknownCost:
      "Поэтому ни одна строка здесь не скажет, какие имена хостов отдаёт сертификат и отдаёт ли хоть одно.",
    itsSecret: "его Secret",
    nothingServingTlsFrom:
      "TLS из {secret} никто не отдаёт, поэтому каждый хост выше либо отклоняется, либо отдаётся открытым текстом.",
    certificateStillServed:
      "Сертификат, который уже лежит в {secret}, продолжает отдаваться, так что это ещё не авария.",
    certificateStillServedUntil:
      "Сертификат, который уже лежит в {secret}, продолжает отдаваться, так что это ещё не авария: он {expiry}.",
    noIssuerNoClusterIssuer: "В этом кластере нет ни Issuer, ни ClusterIssuer.",
    certManagerNeedsIssuer:
      "Без него cert-manager ничего не подписывает, поэтому любой Certificate здесь останется невыпущенным, пока он не появится.",
    issuersCouldNotBeRead: "не удалось прочитать издателей",
    containerIsWaiting: "{container} ожидает · {reason}",
    schedulerHasNotPlacedIt: "Планировщик ещё не разместил его на узле.",
    noContainerHasStarted:
      "Ни один контейнер не запустился: этот под сейчас {status}.",
    recentEventsSayMore:
      "{explanation} Подробнее можно узнать в недавних событиях на вкладке «Обзор».",
    podDeclaresNoContainers: "В этом поде не объявлено ни одного контейнера.",
    nothingToInspectUntilSpecFixed:
      "Смотреть нечего, пока не исправлен его spec.",
    couldNotReadKindData: "Не удалось прочитать данные этого {kind}.",
    couldNotReadWorkloadPods: "Не удалось прочитать поды этой нагрузки.",
    couldNotReadCronJobRuns: "Не удалось прочитать запуски этого CronJob.",
    couldNotReadKindManifest: "Не удалось прочитать манифест этого {kind}.",
    clusterIpOnlyInside:
      "Service типа {type} доступен только изнутри кластера. Чтобы обратиться к этому Service со своей машины, пробросьте к нему порт.",
    integrationsPageLists:
      "На странице «{link}» перечислены все расширения, которые знает приложение, и то, что даёт каждое из них.",
    accessExternalLb: "Снаружи (LoadBalancer)",
    accessExternalLbHint: "Доступ по IP-адресу балансировщика",
    accessExternalNodePort: "Снаружи (NodePort)",
    accessExternalNodePortHint: "Доступ по IP-адресу любого узла кластера",
    accessExternalName: "Внешнее имя",
    accessExternalNameHint: "DNS-псевдоним для внешнего сервиса",
    accessExternalIpHint:
      "kube-proxy отвечает на нём там, где сеть направляет его на узел",
    accessInternalFullDns: "Внутри (полное DNS-имя)",
    accessInternalFullDnsHint: "Из любого пространства имён кластера",
    accessInternalShort: "Внутри (короткое имя)",
    accessInternalShortHint: "Только из того же пространства имён",
    mountedByNothing: "не смонтирован ни одним контейнером",
    allocatableNote: "что планировщик может раздать",
    nodeResourcesNote:
      "capacity: вся машина; allocatable: что предлагает kubelet; requested: что планировщик уже пообещал",
    nodeBudgetQuestion:
      "Не удалось прочитать, что зарезервировано на этом узле.",
    nodeBudgetFailed: "Запрошено и лимит неизвестны: {error}",
    nodeBudgetRefused: {
      one: "Запрошено и лимит неизвестны: список подов в {n} пространстве имён отклонён ({namespaces}). Сумма по остальным была бы меньшим числом, выданным за целое, поэтому её нет.",
      few: "Запрошено и лимит неизвестны: список подов в {n} пространствах имён отклонён ({namespaces}). Сумма по остальным была бы меньшим числом, выданным за целое, поэтому её нет.",
      many: "Запрошено и лимит неизвестны: список подов в {n} пространствах имён отклонён ({namespaces}). Сумма по остальным была бы меньшим числом, выданным за целое, поэтому её нет.",
      other:
        "Запрошено и лимит неизвестны: список подов в {n} пространствах имён отклонён ({namespaces}). Сумма по остальным была бы меньшим числом, выданным за целое, поэтому её нет.",
    },
    nodeBudgetRule: {
      one: "Запрошено: большее из двух (init-контейнер вместе с sidecar-контейнерами, запущенными до него; сумма контейнеров и sidecar-контейнеров) плюс overhead, по {n} поду, занимающему место здесь",
      few: "Запрошено: большее из двух (init-контейнер вместе с sidecar-контейнерами, запущенными до него; сумма контейнеров и sidecar-контейнеров) плюс overhead, по {n} подам, занимающим место здесь",
      many: "Запрошено: большее из двух (init-контейнер вместе с sidecar-контейнерами, запущенными до него; сумма контейнеров и sidecar-контейнеров) плюс overhead, по {n} подам, занимающим место здесь",
      other:
        "Запрошено: большее из двух (init-контейнер вместе с sidecar-контейнерами, запущенными до него; сумма контейнеров и sidecar-контейнеров) плюс overhead, по {n} подам, занимающим место здесь",
    },
    unknownWord: "неизвестно",
    noUsageSource: "источника нет",
    noPodsOnNode: "На этом узле нет подов",
    placementNote: "что облако сообщает об этом узле и о его расположении",
    everyPort: "любой порт",
    portNumber: "порт {port}",
    noSuchIntegration: "такой интеграции нет",
    couldNotReadMeshRouting: "Не удалось прочитать маршрутизацию этой сети",
    meshRoutingRequestFailed:
      "Каждый маршрут на этой странице задан объектом Gateway, VirtualService или DestinationRule в этом API-сервере, а запрос к ним не удался, поэтому цепочка была бы догадкой, а не ответом.",
    istioPageDescription:
      "Что маршрутизирует эта сеть и где заканчивается каждое имя хоста.",
    readingMesh: "Читаем сеть…",
    noVirtualServiceRoutes:
      "Ни один VirtualService здесь ничего не маршрутизирует, поэтому рисовать нечего.",
    istioNothingRoutes:
      "Istio здесь установлен, и через него ничего не маршрутизируется.",
    istioNoVirtualServiceHost:
      "Ни один VirtualService не объявляет хост. Сеть по-прежнему передаёт трафик между нагрузками с sidecar, это поведение по умолчанию, и объекта оно не требует. Но правил маршрутизации нет, и рисовать нечего.",
    noHostVirtualServiceMatches:
      "Ни один хост, VirtualService или назначение здесь этому не соответствует.",
    noGatewayServesIt: "ни один Gateway его не обслуживает",
    subsetNotDefined: "набор не определён",
    weightsDoNotAddUp: "веса не сходятся",
    routingState: "маршрутизируется",
    inMeshOnly: "только внутри сети",
    throughGateways: "через {list}",
    everyRequest: "любой запрос",
    nowhere: "в никуда",
    theRuleFor: "правило для",
    noEdgeListener: "нет слушателя на границе",
    notInThisCluster: "нет в этом кластере",
    servesOtherHosts: "обслуживает другие хосты",
    noSubset: "без набора",
    definesList: "определяет {list}",
    noSubsets: "ни одного набора",
    noRuleNamesThisHost: "ни одно правило не называет этот хост",
    outsideThisCluster: "вне этого кластера",
    notThisClustersPods: "это поды не этого кластера",
    maybeThisClustersService: "Service не прочитаны; возможно, он здесь",
    subsetUnconfirmed: "определён, если это тот Service; Service не прочитаны",
    istioSubsetsMaybeRouted:
      "{list}: маршрут идёт через хост, который подтвердили бы непрочитанные Services",
    matchShownAsWrittenBecause:
      "Это условие показано ровно так, как написано, потому что {reason}.",
    matchFieldsNotInterpreted: {
      one: "Показано ровно так, как написано: {list} здесь не интерпретируется.",
      few: "Показано ровно так, как написано: {list} здесь не интерпретируются.",
      many: "Показано ровно так, как написано: {list} здесь не интерпретируются.",
      other:
        "Показано ровно так, как написано: {list} здесь не интерпретируются.",
    },
    istioNoGatewayServes: "Ни один Gateway не обслуживает {host}",
    istioGatewaysAbsentNote: {
      one: "{list} назван здесь и в этом кластере не существует. Istio принимает ссылку без возражений, а VirtualService не получает на границе ничего. И нигде нет ни статуса, ни события, ни условия, которое бы об этом сказало.",
      few: "{list} названы здесь и в этом кластере не существуют. Istio принимает ссылку без возражений, а VirtualService не получает на границе ничего. И нигде нет ни статуса, ни события, ни условия, которое бы об этом сказало.",
      many: "{list} названы здесь и в этом кластере не существуют. Istio принимает ссылку без возражений, а VirtualService не получает на границе ничего. И нигде нет ни статуса, ни события, ни условия, которое бы об этом сказало.",
      other:
        "{list} названы здесь и в этом кластере не существуют. Istio принимает ссылку без возражений, а VirtualService не получает на границе ничего. И нигде нет ни статуса, ни события, ни условия, которое бы об этом сказало.",
    },
    istioGatewaysCoverNothingNote: {
      one: "{list} существует, но ни один сервер на нём не покрывает это имя хоста, поэтому на границе его никто не слушает. VirtualService остаётся корректным YAML, который не получает ни одного запроса.",
      few: "{list} существуют, но ни один сервер на них не покрывает это имя хоста, поэтому на границе его никто не слушает. VirtualService остаётся корректным YAML, который не получает ни одного запроса.",
      many: "{list} существуют, но ни один сервер на них не покрывает это имя хоста, поэтому на границе его никто не слушает. VirtualService остаётся корректным YAML, который не получает ни одного запроса.",
      other:
        "{list} существуют, но ни один сервер на них не покрывает это имя хоста, поэтому на границе его никто не слушает. VirtualService остаётся корректным YAML, который не получает ни одного запроса.",
    },
    istioSubsetUndefinedTitle:
      "{name} маршрутизирует в набор {subset}, а его никто не определяет",
    istioSubsetRuleDeclaresNote:
      "DestinationRule называет {host} и объявляет {declares}. У Istio нет эндпоинтов, куда отправить этот маршрут, и каждый запрос по нему получает 503.",
    istioSubsetDeclaredNot: "{list}, но не {subset}",
    istioNoSubsetsAtAll: "вообще ни одного набора",
    istioNoRuleNamesHostNote:
      "Ни один DestinationRule в этом кластере вообще не называет {host}, поэтому набор {subset} нигде не определён. Набор задаётся селектором меток, который должен существовать до того, как в него можно маршрутизировать; каждый запрос по этому маршруту получает 503.",
    istioWeightsTitle: "Веса в этом правиле дают в сумме {sum}, а не 100",
    istioWeightsNote:
      "Istio делит трафик маршрута на сто, поэтому {detail}. Какая доля обслуживается на самом деле, эти объекты не сообщают.",
    istioWeightsUnder:
      "{percent}% запросов, подходящих под это правило, не покрыты ни одним назначением, которое оно называет",
    istioWeightsOver:
      "записанные здесь доли не совпадут с теми, что будут обслужены",
    istioRouteResolves503:
      "{detail}. Маршрут разрешается, но каждый запрос получает 503.",
    istioNoGatewayObjects:
      "В этом кластере нет объектов Gateway, поэтому на границе сети ничего не опубликовано. Трафик между нагрузками с sidecar по-прежнему идёт, и Gateway для него не нужен.",
    istioGatewaysDescription:
      "Что сеть слушает на своей границе и какие хосты привязаны к каждому. Gateway, к которому ничего не привязано, остаётся слушателем без маршрутов за ним.",
    noServers: "нет серверов",
    nothingBindsToIt: "к нему ничего не привязано",
    istioNoDestinationRules:
      "В этом кластере нет объектов DestinationRule. Каждый маршрут доходит до подов своего Service без промежуточного набора, и это обычный случай.",
    istioRoutedDefinedNowhereNote:
      "Набор задаётся селектором меток, который должен существовать до того, как маршрут сможет его назвать. Istio принимает ссылку и отвечает на каждый запрос по этому маршруту кодом 503.",
    istioSubsetsDescription:
      "Каждый DestinationRule, наборы, которые он определяет, и маршрутизируется ли в них что-нибудь.",
    noSubsetsTrafficPolicyOnly: "без наборов, только политика трафика",
    theLoadBalancerInFront: "балансировщик перед ним",
    cannotPullImage: "{container} не может загрузить свой образ",
    imagePullRetrying:
      "скачивается повторно: kubelet ждёт всё дольше после каждой попытки. Проверьте имя, тег или учётные данные для загрузки.",
    startsAndExits:
      "{container} запускается и тут же завершается, раз за разом",
    crashRestartsWithLastRun: {
      one: "уже {n} перезапуск; последний запуск закончился {how}.",
      few: "уже {n} перезапуска; последний запуск закончился {how}.",
      many: "уже {n} перезапусков; последний запуск закончился {how}.",
      other: "уже {n} перезапуска; последний запуск закончился {how}.",
    },
    crashRestartsNoLastRun: {
      one: "уже {n} перезапуск.",
      few: "уже {n} перезапуска.",
      many: "уже {n} перезапусков.",
      other: "уже {n} перезапуска.",
    },
    probeFailingUnnamed: "Проба {probe} не проходит, контейнер неизвестен",
    probeFailing: "{container}: проба {probe} не проходит",
    probeLikelyRestartCause:
      "Скорее всего, поэтому он перезапускается: kubelet убивает контейнер, у которого liveness-проба не проходит.",
    restartedExitUnreported:
      "{container} перезапускался, а о последнем завершении kubelet не сообщает",
    restartsExitUnreportedDetail: {
      one: "Уже {n} перезапуск. Kubelet не сообщает, чем закончился последний запуск, поэтому неизвестно, падает ли контейнер до сих пор.",
      few: "Уже {n} перезапуска. Kubelet не сообщает, чем закончился последний запуск, поэтому неизвестно, падает ли контейнер до сих пор.",
      many: "Уже {n} перезапусков. Kubelet не сообщает, чем закончился последний запуск, поэтому неизвестно, падает ли контейнер до сих пор.",
      other:
        "Уже {n} перезапуска. Kubelet не сообщает, чем закончился последний запуск, поэтому неизвестно, падает ли контейнер до сих пор.",
    },
    cannotBeBuilt: "{container} нельзя собрать по этой спецификации",
    missingConfigMapSecretOrVolume:
      "ConfigMap, Secret или том, который называет контейнер, отсутствует или в нём нет такого ключа.",
    waitingToStart: "{container} ждёт запуска",
    containerExitedWith: "{container} завершился с кодом {code}",
    lastRunNotClean:
      "{how}: последний запуск этого контейнера завершился не штатно.",
    noNodeWillTakePod: "Ни один узел не берёт этот под",
    waitingForNode: "Ждёт размещения на узле",
    conditionIsStatus: "{type}: {status}",
    thisPodFailed: "Этот под завершился с ошибкой",
    certificateExpired: "сертификат истёк",
    certificateRunningOut: "сертификат заканчивается",
    certificateMissing: "сертификата нет",
    canaryShadowingNothing: "canary ничего не перекрывает",
    servedInTheClear: "обслуживается без шифрования",
    splitShares: "делится {shares}",
    tlsFrom: "TLS из {name}",
    tlsControllerCertificate: "TLS, сертификат выбирает контроллер",
    tlsDefaultCertificate: "TLS, сертификат по умолчанию: {name} не существует",
    noTls: "без TLS",
    tlsEveryHost: "все хосты",
    tlsNotChecked: "TLS не проверен",
    doorNotChecked: "NetworkPolicy не проверена",
    relatedShortBy:
      "Интеграция, которая читает объекты {kind}, не ответила, поэтому ниже не хватает неизвестно скольких.",
    relatedNothing:
      "Связей нет: этот {kind} сейчас не называет ни одного другого объекта, и ничто в кластере им не владеет.",
    relatedUnread:
      "Объекты {kind} не читает ни одна интеграция этого приложения, поэтому здесь неизвестно, с чем связан этот объект. Это пробел в приложении, а не факт о кластере. Что объект говорит о себе сам, показывают его spec и status на соседних вкладках.",
    relatedOwnerOnly:
      "Показана только ссылка на владельца, которая есть у любого объекта. Объекты {kind} не читает ни одна интеграция этого приложения, поэтому остальное, на что указывает этот объект, здесь не показано.",
    stopNoServiceToSendTo: "нет service, куда отправлять",
    stopSelectorMatchesNothing: "селектор ничего не находит",
    stopScaledToZeroUnder: "масштабирован до нуля",
    stopPodsBeingMadeUnder: "поды создаются",
    stopPodsRefusedUnder: "поды запрещены",
    stopNothingPublishedYet: "пока ничего не опубликовано",
    stopRunningNoneReady: "работают, но ни один не готов",
    stopNotScheduled: "не размещены на узле",
    stopNotStarted: "не запустились",
    stopCrashLooping: "перезапускаются в цикле",
    stopTerminating: "удаляются",
    stopFinished: "завершились",
    stopNoneReady: "ни один не готов",
    causeFailingReadiness: "не проходят проверку готовности",
    causeSeveral: "по разным причинам",
    causeOwnStatus: "причину называет их собственный статус",
    causeComingUp: "ещё запускаются",
    causePodsUnread:
      "поды не прочитаны, поэтому неизвестно, запускаются ли они",
    causeMakersUnread:
      "нагрузки не прочитаны, поэтому неизвестно, не масштабирована ли одна до нуля",
    stopComingUp: "запускаются",
    causeOnServicePage: "причину покажет страница Service",
    stopNoPortToSendTo: "нет порта, куда отправлять",
    stopPolicyShutUnder: "закрыто NetworkPolicy",
    everyRequest503:
      "{reason}. Этот хост отвечает, но на каждый запрос отдаёт 503.",
    nginxUpstreamRefused:
      "{reason}. Этот хост отвечает, но поды не принимают соединение от nginx, поэтому запрос получает 502, или 504 после proxy-connect-timeout, если сеть отбрасывает пакеты, а не отклоняет их.",
    servedInClearTitle:
      "Обслуживается без шифрования: этот хост никто не отдаёт по TLS",
    nginxClearRedirectAnyway:
      "Ни один Ingress этого хоста не объявляет сертификат, поэтому nginx отдаёт его только на :80. У одного из них есть ssl-redirect. Он выглядит как защита, но ничего не делает: nginx применяет этот редирект только там, где у Ingress есть сертификат, на который можно перенаправить.",
    nginxClearNote:
      "Ни один Ingress этого хоста не объявляет сертификат, поэтому nginx отдаёт его только на :80, и зашифрованного способа до него добраться нет, даже если клиент его просит.",
    twoIngressesClaimPath: "Два Ingress претендуют на {path} этого хоста",
    nginxDuplicateWinner:
      "nginx обслуживает {object}, потому что в конфликте побеждает более старый объект, и пишет в свой лог предупреждение, которое больше нигде в этом кластере не видно. Второй не срабатывает никогда.",
    nginxDuplicateTie:
      "nginx разрешает спор по времени создания и обслуживает более старый объект; здесь его указывают не оба, поэтому кто именно обслуживает запрос, отсюда сказать нельзя.",
    canaryShadowingNothingTitle:
      "{name} является canary, который ничего не перекрывает",
    canaryShadowingNothingNote:
      "Canary-Ingress вливается в server-блок хоста, который уже обслуживает другой Ingress. Этот хост не обслуживает никакой другой Ingress, поэтому вливать его некуда, и nginx не направит к нему ни одного запроса. Объект остаётся корректным YAML, который не делает ничего.",
    secretNotACertificate: "{name} не удалось прочитать как сертификат",
    tlsSecretMissingTitle: "Secret {name} не существует",
    tlsSecretMissingNote:
      "{controller} отвечает по HTTPS для этого хоста своим сертификатом по умолчанию. Если его никто не настроил, это самоподписанный «{certificate}», который отвергает любой браузер. Создайте {secret} или укажите в маршруте существующий Secret.",
    secretNotParsable:
      "Secret на месте, но то, что в нём лежит, приложение не смогло разобрать как сертификат.",
    certExpiryBrowserNote:
      "Как только он истечёт, любой браузер перестанет открывать этот хост, и ни Ingress, ни Service об этом не скажут.",
    traefikRoutingRequestFailed:
      "Маршруты на этой странице берутся из Ingress и IngressRoute этого API-сервера, и запрос к ним не удался: таблица была бы догадкой, а не ответом.",
    traefikPageDescription:
      "Что обслуживает этот прокси и куда идёт каждое имя хоста.",
    traefikRestOnNodeHint:
      "Наведите на узел, чтобы подсветить всё в одном ребре от него. Хост ведёт к своим путям и их цепочке, Service ведёт на свою страницу. Каждая линия означает, что один объект называет другой.",
    traefikRunningNothingRoutes:
      "Traefik здесь работает, но к нему ничего не направлено.",
    traefikNoRouteClaimsClass:
      "Ни одного IngressRoute нет, и ни один Ingress не называет IngressClass, который забирает себе этот прокси. Ingress, называющий класс, который никто не обслуживает, остаётся корректным YAML без событий и без ошибок и просто никогда не обслуживается.",
    theEdge: "граница сети",
    tlsEndsAt: "TLS заканчивается: {name}",
    everyEntryPoint: "все точки входа",
    throughWord: "через",
    anApiObject: "объект API",
    insideTheProxy: "внутри прокси",
    thePathThrough: "путь через {path}",
    notReadLower: "не прочитано",
    podsNotReadLower: "поды не прочитаны",
    kindRule: "правило {kind}",
    shownInFullBelow: "полностью показано ниже",
    traefiksOwnNotService: "собственный объект Traefik, а не Service",
    notPods: "не поды",
    ruleShownAsWrittenBecause:
      "Правило показано ровно так, как написано, потому что {reason}.",
    shownExactlyAsWritten: {
      one: "Показано ровно так, как написано: {list} здесь не интерпретируется.",
      few: "Показано ровно так, как написано: {list} здесь не интерпретируются.",
      many: "Показано ровно так, как написано: {list} здесь не интерпретируются.",
      other:
        "Показано ровно так, как написано: {list} здесь не интерпретируются.",
    },
    notFoundInThisCluster: "в этом кластере не найдено",
    traefikRouteDropped:
      "{reason}. Traefik выбрасывает этот маршрут, поэтому запрос получает 404 или уходит в другой подходящий маршрут.",
    traefikRouteRefused:
      "{reason}. Traefik держит этот маршрут, но поды не принимают соединение, поэтому запрос получает 502, или 504 по таймауту соединения, если сеть отбрасывает пакеты, а не отклоняет их.",
    traefikRouteDroppedOr503:
      "{reason}. Traefik выбрасывает этот маршрут или отвечает на него 503, смотря по allowEmptyServices, а его прочитать не удалось.",
    traefikClearLoadedNote: {
      one: "{secret} указан в spec.tls, но Traefik берёт из этого поля только сертификат. Маршрут отдаётся по TLS с аннотацией router.tls или на TLS entry point, а этот хост привязан к {list}, которая не терминирует TLS и никуда не перенаправляет.",
      few: "{secret} указан в spec.tls, но Traefik берёт из этого поля только сертификат. Маршрут отдаётся по TLS с аннотацией router.tls или на TLS entry point, а этот хост привязан к {list}, которые не терминируют TLS и никуда не перенаправляют.",
      many: "{secret} указан в spec.tls, но Traefik берёт из этого поля только сертификат. Маршрут отдаётся по TLS с аннотацией router.tls или на TLS entry point, а этот хост привязан к {list}, которые не терминируют TLS и никуда не перенаправляют.",
      other:
        "{secret} указан в spec.tls, но Traefik берёт из этого поля только сертификат. Маршрут отдаётся по TLS с аннотацией router.tls или на TLS entry point, а этот хост привязан к {list}, которые не терминируют TLS и никуда не перенаправляют.",
    },
    traefikResourceBackendTitle:
      "Traefik пропускает {path}: его бэкенд {resource}, API-объект, поэтому запрос получает 404 или уходит в другой подходящий маршрут",
    traefikResourceBackendNote:
      "Traefik ведёт Ingress только в Service и пишет «Resource backends are not supported» в свой лог, который больше нигде в кластере не виден.",
    traefikClearNote: {
      one: "Ни у одного маршрута этого хоста нет сертификата, а сам он привязан к {list}, которая не терминирует TLS и никуда не перенаправляет. Зашифрованного способа до него добраться нет, даже если клиент его просит.",
      few: "Ни у одного маршрута этого хоста нет сертификата, а сам он привязан к {list}, которые не терминируют TLS и никуда не перенаправляют. Зашифрованного способа до него добраться нет, даже если клиент его просит.",
      many: "Ни у одного маршрута этого хоста нет сертификата, а сам он привязан к {list}, которые не терминируют TLS и никуда не перенаправляют. Зашифрованного способа до него добраться нет, даже если клиент его просит.",
      other:
        "Ни у одного маршрута этого хоста нет сертификата, а сам он привязан к {list}, которые не терминируют TLS и никуда не перенаправляют. Зашифрованного способа до него добраться нет, даже если клиент его просит.",
    },
    twoObjectsClaimPath: "Два объекта претендуют на {path} этого хоста",
    traefikDuplicateWinner:
      "выигрывает, потому что {because}, а остальные для этого пути не срабатывают никогда.",
    traefikPriorityDeclared:
      "он объявляет приоритет {n}, выше объявленного или подставленного веса остальных",
    traefikPriorityLongest:
      "его правило самое длинное, а это и есть приоритет по умолчанию у Traefik для роутера, который приоритет не объявляет",
    traefikDuplicateTied:
      "имеют одинаковый приоритет, объявленный или подставленный по длине правила; какой из них выберет Traefik, из самих объектов не следует.",
    traefikDuplicateUnsettled:
      "оба подходят под него. Traefik разрешает спор по приоритету роутера, объявленному или подставленному по длине его правила. Для Ingress это правило Traefik генерирует сам, и приложение его не видит, поэтому отсюда не определить, кто из них обслуживает запрос.",
    noMiddlewareObjects:
      "В этом кластере нет объектов Middleware. Traefik обслуживает все маршруты без них, и это обычное дело.",
    middlewaresDescription:
      "Все они и кто их использует. Middleware, на который никто не ссылается, не делает ничего, и больше нигде в приложении этого не увидеть.",
    middlewareUnreferenced:
      "его не называет ни один маршрут, chain, точка входа или HTTPRoute, так что эта конфигурация ничего не делает",
    middlewareNamersUnread:
      "его не называет ни один маршрут и ни один chain; называет ли его точка входа или HTTPRoute, прочитать не удалось",
    readingTheProxy: "Читаем прокси…",
    cannotSayWhatTraefikListensOn:
      "Этот кластер не может сказать, что слушает Traefik.",
    entryPointsAreStatic:
      "Точки входа задаются статической конфигурацией: они есть только во флагах, с которыми запущен прокси, и в API-сервере их не хранит ничто.",
    entryPointsDescription:
      "Что слушает прокси, какие из них терминируют TLS и какие хосты приходят на каждую. Здесь ответ на вопрос «почему мой маршрут на :80».",
    plainLower: "без шифрования",
    redirectsTo: "перенаправляет на {target}",
    plainEntryPointsHead: {
      one: "{list} не терминирует TLS и никуда не перенаправляет.",
      few: "{list} не терминируют TLS и никуда не перенаправляют.",
      many: "{list} не терминируют TLS и никуда не перенаправляют.",
      other: "{list} не терминируют TLS и никуда не перенаправляют.",
    },
    plainEntryPointsNote:
      "Маршрут, который не называет точку входа, привязан ко всем сразу, поэтому каждый хост этого кластера доступен и без шифрования, включая те, у которых есть сертификат. Редирект на самой точке входа чинит все сразу; middleware с редиректом чинит один маршрут.",
    theProxyTitle: "Прокси",
    theProxyDescription:
      "Где на самом деле диагностируется проблема с Traefik: его собственные поды и его собственные логи.",
    traefikClaimsNoClass:
      "Traefik работает и не забирает ни одного IngressClass, поэтому ни один Ingress в этом кластере не дотянется до него по классу.",
    renewalNotReadable:
      "Сертификат выше прочитан из Secret. Прочитать, кто его продлевает, не удалось: {error}",
    renewedAutomaticallyBy: "Продлевается автоматически объектом",
    nextRenewalAt: ", следующее {when}",
    issuanceFailed: "не удалось",
    issuanceNotFinished: "не завершено",
    issuanceInProgress: "выполняется",
    startedWhen: "начато {when}",
    renewsAutomatically: "продлевается автоматически {when}",
    renewalNotFinished: "Продление не завершено",
    noEventsInScope: "Событий в {scope} пока нет.",
    noWarningsInScopeHiding: {
      one: "Предупреждений в {scope} нет; фильтр по типу скрывает ещё {n} событие.",
      few: "Предупреждений в {scope} нет; фильтр по типу скрывает ещё {n} события.",
      many: "Предупреждений в {scope} нет; фильтр по типу скрывает ещё {n} событий.",
      other:
        "Предупреждений в {scope} нет; фильтр по типу скрывает ещё {n} события.",
    },
    noNormalInScopeHiding: {
      one: "Обычных событий в {scope} нет; фильтр по типу скрывает {n} предупреждение.",
      few: "Обычных событий в {scope} нет; фильтр по типу скрывает {n} предупреждения.",
      many: "Обычных событий в {scope} нет; фильтр по типу скрывает {n} предупреждений.",
      other:
        "Обычных событий в {scope} нет; фильтр по типу скрывает {n} предупреждения.",
    },
    noWarningsInScopeFiltered:
      "Предупреждений в {scope} нет; фильтр по типу не показывает остальные события.",
    noNormalInScopeFiltered:
      "Обычных событий в {scope} нет; фильтр по типу не показывает предупреждения.",
    noWarningsInWindowFiltered:
      "Предупреждений в {scope} за {range} нет; фильтр по типу не показывает остальные события.",
    noNormalInWindowFiltered:
      "Обычных событий в {scope} за {range} нет; фильтр по типу не показывает предупреждения.",
    noEventsMatch:
      "В {scope} нет событий по запросу «{query}». Фильтр смотрит на причину, объект, его пространство имён и сообщение.",
    drainExplained:
      "Узел закрывается для планирования, и каждый под на нём, который контроллер может пересоздать, вытесняется. Поды DaemonSet остаются.",
    readingWhatRefusesToMove: "Читаем, что откажется переезжать…",
    budgetsUnread:
      "Бюджеты прерываний на этом узле прочитать не удалось, поэтому бюджет, не разрешающий вытеснение, здесь не назван: {why}",
    budgetsNoStatus:
      "Контроллер ещё не записал статус этих бюджетов, поэтому неизвестно, разрешат ли они вытеснение: {names}",
    drainKeepsAsking:
      "Освобождение перевезёт что сможет и продолжит спрашивать про остальных, как это делает kubectl. Ничего не удаляется ради обхода бюджета, и остановить можно в любой момент.",
    evictUnmanagedPodsExplained:
      "Их некому вернуть, поэтому после переезда их просто не станет.",
    evictPodsWithLocalDataExplained:
      "То, что лежит в их emptyDir, переезда не переживёт.",
    waitingOnTheseExplained:
      "Они уедут сами, как только кластер позволит. Если закрыть окно, освобождение не прервётся.",
    drainFirstReportMissing:
      "Нет ни одного отчёта о ходе освобождения. Возможно, оно уже закончилось.",
    drainReportsMissed:
      "Часть сообщений этого освобождения потерялась по дороге в окно, так что оно, возможно, уже закончилось. Здесь показано последнее, что дошло.",
    drainEndingMissed:
      "Освобождение закончилось, а сообщение о том, чем именно, потерялось по дороге в окно. Здесь показано последнее, что дошло.",
    drainReportMissing:
      "Отчёт об освобождении не пришёл. Результат неизвестен. Перед повторной попыткой проверьте состояние узла.",
    drainNotStarted: "Освобождение отменено до запуска.",
    drainCheckNode:
      "Кластер ещё может выполнить отправленный запрос. Перед повторной попыткой проверьте состояние узла.",
    stoppedExplained:
      "Здесь ожидание ничего не изменит: на каждого нужен ответ, который можете дать только вы.",
    notNowExplained:
      "Kubernetes отказывает им на время, а не насовсем: обычно мешает бюджет прерываний без запаса, иногда сам API придерживает поток.",
    budgetRuleHealthyCovering:
      "{rule}, работоспособных {healthy} из {expected}, покрывает здесь {pods}.",
    budgetCannotAllow:
      "Он требует столько здоровых подов, сколько покрывает, поэтому освобождение не завершится, пока не изменят бюджет или число реплик.",
    couldNotReadClusterState: "Не удалось прочитать состояние кластера",
    noClusterOverviewAccess:
      "У вас нет прав на просмотр всего кластера. Откройте пространство имён, к которому у вас есть доступ: введите его имя в выборе пространства имён сверху.",
    noClusterOverviewAccessIn: {
      one: "У вас нет прав на просмотр всего кластера, но пространство имён {namespaces} вам доступно: выберите его сверху.",
      few: "У вас нет прав на просмотр всего кластера, но вам доступны пространства имён {namespaces}: выберите одно из них сверху.",
      many: "У вас нет прав на просмотр всего кластера, но вам доступны пространства имён {namespaces}: выберите одно из них сверху.",
      other:
        "У вас нет прав на просмотр всего кластера, но вам доступны пространства имён {namespaces}: выберите одно из них сверху.",
    },
    noScopeOverviewAccess:
      "У вас нет прав на чтение {scope}. Введите другое пространство имён в выборе сверху.",
    refusedClusterWide:
      "Получить этот список по всему кластеру не разрешено. Пространство имён, к которому у вас есть доступ, может ответить.",
    refusedClusterWideOnly:
      "Получить этот список по всему кластеру не разрешено.",
    refusedAcrossCluster:
      "Получить этот список по всему кластеру не разрешено. Выберите сверху пространство имён, к которому у вас есть доступ.",
    listableIn: {
      one: "Получить этот список по всему кластеру не разрешено, но в {namespaces} он доступен: выберите это пространство имён сверху.",
      few: "Получить этот список по всему кластеру не разрешено, но он доступен в пространствах имён {namespaces}: выберите одно из них сверху.",
      many: "Получить этот список по всему кластеру не разрешено, но он доступен в пространствах имён {namespaces}: выберите одно из них сверху.",
      other:
        "Получить этот список по всему кластеру не разрешено, но он доступен в пространствах имён {namespaces}: выберите одно из них сверху.",
    },
    listableInNamespaces: {
      one: "В {namespaces} этот список доступен.",
      few: "Этот список доступен в пространствах имён {namespaces}.",
      many: "Этот список доступен в пространствах имён {namespaces}.",
      other: "Этот список доступен в пространствах имён {namespaces}.",
    },
    listableInUnchecked: {
      one: "В {namespaces} этот список доступен, если такое пространство имён есть: список пространств имён прочитать не удалось, проверить нечем.",
      few: "Этот список доступен в {namespaces}, если такие пространства имён есть: список пространств имён прочитать не удалось, проверить нечем.",
      many: "Этот список доступен в {namespaces}, если такие пространства имён есть: список пространств имён прочитать не удалось, проверить нечем.",
      other:
        "Этот список доступен в {namespaces}, если такие пространства имён есть: список пространств имён прочитать не удалось, проверить нечем.",
    },
    refusedAskingAgain: "Отказ получен {age}; спрашиваем кластер снова.",
    refusedClusterWideAndIn: {
      one: "Получить этот список не разрешено ни по всему кластеру, ни в {namespaces}.",
      few: "Получить этот список не разрешено ни по всему кластеру, ни в пространствах имён {namespaces}.",
      many: "Получить этот список не разрешено ни по всему кластеру, ни в пространствах имён {namespaces}.",
      other:
        "Получить этот список не разрешено ни по всему кластеру, ни в пространствах имён {namespaces}.",
    },
    headroomNeedsReads:
      "Запас планировщика и поды на каждом узле не показаны: не удалось прочитать {kinds} по всему кластеру, а складываются именно они.",
    nodesUnread:
      "Не удалось прочитать узлы кластера. Ёмкость и запас ресурсов для планирования неизвестны.",
    noNodeAccess:
      "У вас нет прав на чтение узлов кластера, поэтому ёмкость и запас планировщика не показаны.",
    controllerLower: "контроллер",
    noneSet: "не заданы",
    couldNotReadManifest: "Не удалось прочитать манифест",
    couldNotReadApplications:
      "Не удалось прочитать Applications этого кластера",
    applicationsUnreadableBody:
      "Всё на этой странице берётся из объектов {kind} в этом API-сервере, а этот запрос не удался, поэтому список был бы догадкой, а не ответом.",
    argoPageDescription:
      "Совпадает ли то, что работает, с тем, что должно работать по git, и что этому мешает там, где не совпадает.",
    acrossEveryNamespace: "{count} по всем пространствам имён",
    readingApplications: "Читаем Applications…",
    argoOwnsNothing: "Argo CD здесь установлен и пока ничем не владеет.",
    argoNoApplicationsBody:
      "В этом кластере нет ни одного {kind}, поэтому из git ничего не доставляется. Контроллер работает и ждёт первого.",
    nothingFailing: "сбоев нет",
    allInSync: "{count}, все синхронизированы",
    noApplicationMatches: "Ни один Application здесь этому не соответствует.",
    argoProjectDestination: "проект {project} → {destination}",
    generatedByName: "сгенерировано {name}",
    noSourceDeclared: "источник не объявлен",
    defaultBranch: "ветка по умолчанию",
    autoSyncSelfHealing: "автосинхронизация, самовосстановление",
    autoSyncOn: "автосинхронизация включена",
    autoSyncOff: "автосинхронизация выключена",
    nothingComparedYet: "сравнения ещё не было",
    lastSyncedAgo: "последняя синхронизация {age} назад",
    neverSynced: "ни разу не синхронизировано",
    syncRunning: "идёт синхронизация",
    syncRunningFor: "Синхронизация идёт уже {age}",
    syncRunningNow: "Идёт синхронизация",
    fromGit: "из git",
    syncedAgo: "синхронизировано {age} назад",
    unknownLower: "неизвестно",
    argoNotComparedYet:
      "Argo ещё не сравнивал этот Application, поэтому объектов не перечисляет.",
    argoManagedElsewhere:
      "Argo развёртывает этот Application в {cluster}. Ничто здесь не говорит, что это кластер на экране, поэтому его объекты ниже названы, но не открываются.",
    argoManagedNoCluster:
      "Этот Application не называет кластер назначения, поэтому его объекты ниже названы, но не открываются.",
    generatedByApplicationSet: "Сгенерировано ApplicationSet",
    editingGeneratedAppUndone:
      ". Правки этого Application отменятся при следующем запуске генератора, поэтому менять нужно ApplicationSet.",
    argoDiffNoAddress:
      "Построчный diff живёт в собственном API Argo, которому нужны учётные данные, которых у приложения нет. А из того, что приложение смогло прочитать, ничто не маршрутизирует {service} на имя хоста, так что отправить вас некуда.",
    argoDiffHostNoScheme:
      "Построчный diff живёт в собственном API Argo, которому нужны учётные данные, которых у приложения нет. {service} обслуживается на {host}, но по TLS или нет, здесь не установлено, поэтому ссылки нет: схему приложение не угадывает.",
    forLineByLineDiff:
      "за построчным diff, которому нужны учётные данные, которых у приложения нет.",
    syncFailingFor:
      "Синхронизация не удаётся уже {age}, а автосинхронизация включена",
    syncFailing: "Синхронизация не удаётся, а автосинхронизация включена",
    argoRetries:
      "Argo повторяет попытки и получает ошибку; ничего не сойдётся, пока не изменится манифест.",
    lastSyncFailedAgo:
      "Последняя синхронизация не удалась {age} назад, а автосинхронизация выключена",
    lastSyncFailed:
      "Последняя синхронизация не удалась, а автосинхронизация выключена",
    nothingRetryingSync:
      "Никто её не повторяет. Всё останется ровно как есть, пока кто-нибудь не синхронизирует заново.",
    outOfSyncLastSynced:
      "Рассинхронизировано: последняя синхронизация {age} назад, а автосинхронизация выключена",
    outOfSyncNeverSynced:
      "Рассинхронизировано и ни разу не синхронизировано, а автосинхронизация выключена",
    driftedNote:
      "Само это не починится. Либо кто-то изменил кластер руками и хотел этого, либо изменил git, а синхронизацию никто не запустил.",
    outOfSyncAutoLastSynced:
      "Рассинхронизировано, хотя автосинхронизация включена: последняя синхронизация {age} назад",
    outOfSyncAuto: "Рассинхронизировано, хотя автосинхронизация включена",
    driftedAutoNote:
      "Автосинхронизация это не исправила. Обычно расходится то, что она не трогает: объект под удаление при выключенном prune, правка в кластере при выключенном self-heal, закрытое окно синхронизации или поле, которое кто-то переписывает после каждой синхронизации.",
    argoNotComparedTitle: "Argo не сравнивал этот Application",
    argoNotComparedNote:
      "Статуса синхронизации нет, и об ошибке Argo не сообщает. Либо контроллер до него ещё не дошёл, либо он не следит за пространством имён {namespace} и не дойдёт никогда.",
    nameIsDegraded: "{name} в состоянии Degraded",
    degradedNote:
      "Он применён и не работает, о чём статус синхронизации ничего не говорит.",
    argoReports: "Argo сообщает: {type}",
    noApplicationSets:
      "В этом кластере нет ни одного ApplicationSet. Каждый Application здесь написан руками, а значит правка в нём останется.",
    applicationSetsDescription:
      "Генератор и сделанные им Application. Всё сгенерированное им получено из шаблона, поэтому правка в таком Application отменится при следующем запуске генератора.",
    generatedNothing: "в этом кластере ничего не сгенерировал",
    noAppProjects:
      "В этом кластере нет ни одного объекта AppProject, даже {name}, который Argo обычно ставит сам. Каждый Application называет проект, значит, один из них называет то, чего нет.",
    projectsDescription:
      "Что каждый проект разрешает Application: из каких репозиториев разворачивать и куда.",
    noRepositoryAllowed: "репозитории не разрешены",
    anyRepository: "любой репозиторий",
    anyRepositoryExcept: "любой репозиторий, кроме {repos}",
    noDestinationAllowed: "назначения не разрешены",
    anyNamespace: "любое пространство имён",
    // After "в": every sentence that takes a scope says where.
    scopeAnyNamespace: "любом пространстве имён",
    scopeNamespaceCount: {
      one: "{n} пространстве имён",
      few: "{n} пространствах имён",
      many: "{n} пространствах имён",
      other: "{n} пространствах имён",
    },
    anyCluster: "любой кластер",
    namespaceOnCluster: "{namespace} в {cluster}",
    readingArgoWorkloads: "Читаем собственные нагрузки Argo…",
    argoWorkloadsUnread:
      "Не удалось перечислить {kinds}, поэтому собственные рабочие нагрузки Argo среди них здесь не показаны.",
    argoWorkloadsDescription:
      "Где на самом деле диагностируется проблема Argo. Репозиторий, до которого он не достучался, и вебхук, который до него не дошёл, видны в логах repo-server и контроллера, а не в статусе какого-либо Application.",
    argoUiDescription:
      "Половине того, что знает Argo, нужны учётные данные, которых у приложения нет, и прежде всего построчному diff. Там, где кластер говорит, как добраться до интерфейса Argo, эта страница передаёт такие вопросы ему.",
    kindNameServes: "{kind} {name} обслуживает",
    anIngressServes: "Ingress обслуживает",
    soEveryApplicationOffersWayIn:
      ", поэтому каждый Application выше даёт путь внутрь.",
    readingWhatRoutes: "Читаем, что маршрутизирует {service}…",
    somethingWord: "Что-то",
    hostNotKnownTls:
      ", но в API-сервере нигде не сказано, обслуживается ли этот хост по TLS: точки входа прокси задаются флагами запуска, а прочитать их приложение не смогло. Вместо того чтобы гадать схему и дать ссылку, которая может не открыться, приложение называет хост и оставляет его вам.",
    nothingRoutesServiceToHostname:
      "Ничто из того, что приложение может прочитать, не маршрутизирует {service} на имя хоста",
    noIngressNoRoutingController:
      ": нет ни Ingress, ни установленного контроллера маршрутизации, которого можно было бы спросить о его собственных объектах",
    serviceIsClusterIpNoRoute:
      ". {service} является ClusterIP, до которого с этой машины нет маршрута, поэтому адрес построить не из чего, а ссылка в ошибку соединения хуже, чем никакой ссылки.",
    everythingReadFromObjects:
      " Всё на этой странице читается из самих объектов {kind} и не требует учётных данных.",
    oneRoutingControllerDidNotAnswer:
      "Один контроллер маршрутизации был опрошен и не ответил:",
    itsObjectsDescription:
      "CRD, которые читает эта страница, для тех, кому нужен сырой объект.",
    loadingTerminal: "Терминал загружается…",
    noMetricsReading:
      "metrics-server не отдаёт показаний по этому объекту; возможно, его контейнеры не запущены",
    helmReleases: "релизы Helm",
    manifests: "манифесты",
    customResourceNotRead:
      "Этот пользовательский ресурс ещё не прочитан. Его spec задаёт CRD, и здесь его пока никто не видел.",
    shellNotPermitted: "С этими правами оболочка недоступна",
    shellWaits: "Оболочка пока не запущена",
    shellWaitsBody:
      "Оболочка запускает живой процесс в {container}, поэтому её запускает только щелчок: по вкладке «{tab}» или по кнопке ниже. Если открыть страницу по ссылке, из восстановленной вкладки или кнопкой «Назад», ничего не запустится.",
    filesWait: "Файлы пока не прочитаны",
    filesWaitBody:
      "Каждая папка читается командой, запущенной в контейнере, поэтому их читает только щелчок: по вкладке «{tab}» или по кнопке ниже. Если открыть страницу по ссылке, из восстановленной вкладки или кнопкой «Назад», файлы не читаются.",
    shellEnded: "Оболочка завершена",
    shellEndedBody:
      "Сейчас в {container} ничего не выполняется. Чтобы открыть новую оболочку, щёлкните вкладку «{tab}», кнопку ниже или контейнер выше.",
    pvUnbound: "не привязан: этот том никто не запрашивает",
    vendorHistoryNotRead: "Не удалось прочитать историю из {vendor}: {reason}",
    vendorDidNotAnswer:
      "{vendor} не ответил: {reason}. Это окно приложение наблюдало само; более длинные интервалы недоступны, пока он не вернётся.",
    longerNeedsPrometheus:
      "Для более длинных интервалов нужен Prometheus: {link}.",
    historyNeedsPrometheus:
      "Без живых показаний их за период может показать Prometheus: {link}.",
    trendsNeedPrometheus: "Для загрузки за период нужен Prometheus: {link}.",
    trendsSortNote:
      "сначала с наименьшим запасом; каждая точка показывает пик своего интервала",
    nodesFromPods:
      "Сумма подов каждого узла: {vendor} не хранит серий по узлу целиком, поэтому kubelet, системные демоны и ОС не учтены, и реальная загрузка выше.",
    nodesSilentTitle: "Ни у одного узла нет серий CPU или памяти в {vendor}",
    nodesSilentAsked:
      "Запрошены {cpu} и {memory}: сначала корневой cgroup каждого узла ({root}), затем сумма контейнеров его подов. Оба ответа пустые.",
    nodesSilentReason:
      "Скорее всего, {vendor} не хранит серии cAdvisor: эндпоинт kubelet /metrics/cadvisor никто не опрашивает, или relabelling их отбрасывает.",
    nodesSilentCheck:
      "Проверьте, опрашивается ли эндпоинт cAdvisor у kubelet, в {monitors}.",
    notLookedShort: "не посмотрели",
    noAllocatableShort: "allocatable не прочитан",
    nodesDidNotList:
      "Не удалось прочитать список узлов, поэтому не к чему привязать замеры: {reason}",
    nodeNoAllocatable:
      "Замеры есть, но allocatable этого узла прочитать не удалось, поэтому долю от него не нарисовать.",
    nodeNoSamplesYet:
      "в окне нет замеров: самому свежему {age}, окно просит {range}",
    noSeriesShort: "нет серий",
    historyWithoutMetricsServer:
      "Текущего замера нет ({reason}). История здесь только из {vendor}.",
    declaredNowOnly:
      "kube-state-metrics в этом Prometheus нет, поэтому неизвестно, что было объявлено раньше в окне; request и limit взяты по сегодняшним цифрам и нарисованы ровной линией.",
    declaredUnknown:
      "Не удалось прочитать, хранит ли kube-state-metrics объявленное, поэтому окно неизвестно в любом случае; request и limit взяты по сегодняшним цифрам и нарисованы ровной линией.",
    declaredSizeNotFullness:
      "Заявленный размер, а не заполненность. metrics-server отдаёт только CPU и память, а сколько тома занято, сообщает kubelet, и его может прочитать Prometheus, но не это приложение.",
    declaredSizeForUnreported:
      "Заявленный размер, а не заполненность: для {n} из них kubelet ничего не сообщает.",
    terminalSessionEnded: "Сессия завершена: {status}",
    valuesHiddenByDefault: "значения по умолчанию скрыты",
    binaryNotText: "двоичные данные, не текст: {size}",
    blindReconcilers: {
      one: "{vendors} не сообщает о расхождениях по объектам: он исправляет их молча, поэтому его объекты попадают сюда, только если сам реконсилятор остановился.",
      few: "{vendors} не сообщают о расхождениях по объектам: они исправляют их молча, поэтому их объекты попадают сюда, только если сам реконсилятор остановился.",
      many: "{vendors} не сообщают о расхождениях по объектам: они исправляют их молча, поэтому их объекты попадают сюда, только если сам реконсилятор остановился.",
      other:
        "{vendors} не сообщают о расхождениях по объектам: они исправляют их молча, поэтому их объекты попадают сюда, только если сам реконсилятор остановился.",
    },
    promCouldNotAsk: "Не удалось ничего спросить у этого Prometheus",
    promPageDescription:
      "Собирает ли этот Prometheus метрики именно этого кластера, чего проверка подключения не скажет, и есть ли в нём метрики, на которых построена история в приложении.",
    promAsking: "Спрашиваем, что он знает…",
    promWhichCluster: "За каким кластером он наблюдает",
    promNodeNamesWhy:
      "Имена узлов, потому что снаружи кластер больше ничем не опознать: пространство имён default есть везде, а имя пода к завтрашнему дню исчезнет.",
    promComparisonFailed: "Сравнить не удалось",
    promForeignNodes: "другие кластеры или узлы, которые этот кластер потерял",
    nothingElse: "больше ничего",
    promNotWatching: "Этот Prometheus не наблюдает за этим кластером",
    promNotWatchingBody: {
      one: "Из {n} узла этого кластера в нём нет ни одного. Адрес отвечает на PromQL, и это всё, что доказала проверка подключения, а все графики истории и объёмов, которые приложение из него берёт, относятся к чужому кластеру.",
      few: "Ни один из {n} узлов этого кластера в нём не встречается. Адрес отвечает на PromQL, и это всё, что доказала проверка подключения, а все графики истории и объёмов, которые приложение из него берёт, относятся к чужому кластеру.",
      many: "Ни один из {n} узлов этого кластера в нём не встречается. Адрес отвечает на PromQL, и это всё, что доказала проверка подключения, а все графики истории и объёмов, которые приложение из него берёт, относятся к чужому кластеру.",
      other:
        "Ни один из {n} узлов этого кластера в нём не встречается. Адрес отвечает на PromQL, и это всё, что доказала проверка подключения, а все графики истории и объёмов, которые приложение из него берёт, относятся к чужому кластеру.",
    },
    promUnseenNodesBody:
      "есть в кластере, но не в Prometheus, поэтому под, попавший на один из них, рисует пустую историю, а она выглядит ровно как под, который ничего не потреблял.",
    promWhatAppAsks: "Что приложение у него спрашивает",
    promFamiliesWhy:
      "Точные имена метрик, которые используют запросы. Отсутствующее семейство отвечает на любой запрос пустым рядом, а пустой ряд рисуется ровной линией, а не пропуском, поэтому отсутствие названо здесь.",
    noSeriesAtAll: "рядов нет вовсе",
    promNothingCarries: "В этом Prometheus нет ничего с именами",
    promMissingFamiliesTail:
      ". Графики, которым его не хватило, показывают только то окно, которое приложение наблюдало само, и гасят интервалы подлиннее. Об ошибке они не сообщают: пустой ответ тоже считается ответом.",
    lokiCouldNotAsk: "Не удалось ничего спросить у этого Loki",
    lokiPageDescription:
      "Хранит ли этот Loki логи именно этого кластера. Проверка подключения об этом не скажет: адрес, отвечающий на LogQL, ничего не говорит о том, чьи строки за ним стоят.",
    lokiNoNamespaces:
      "Пространства имён этого кластера прочитать не удалось, поэтому сравнивать с тем, что хранит Loki, нечего.",
    lokiReadingNamespaces: "Читаем пространства имён кластера…",
    lokiCouldNotListNamespaces:
      "Не удалось прочитать список пространств имён, так что спрашивать Loki пока не о чем.",
    lokiAsking: "Просим у него хотя бы одну строку…",
    lokiNamespacesTitle: "Пространства имён, по которым у него есть строки",
    lokiOneLineProof:
      "Одной строки достаточно как доказательства, поэтому запрашивается ровно одна. Пространство имён, ничего не писавшее за это окно, не доказывает ни того, ни другого, поэтому пустой ответ показан как вопрос, а не как приговор.",
    lokiQueryFailed: "запрос не удался",
    lokiHasLines: "строки есть",
    lokiNothingInWindow: "в этом окне ничего",
    lokiHoldsNone:
      "Этот Loki не хранит ни одного пространства имён этого кластера",
    lokiHoldsNoneBody:
      "Ни у одного из опрошенных пространств имён нет ни строки за последний час. Адрес отвечает на LogQL, и это всё, что доказала проверка подключения. Значит, за ним, скорее всего, логи другого кластера, и предложение истории в просмотрщике логов так и будет отвечать пустотой.",
    lokiFailureNotAbsence:
      "Неудавшийся запрос ещё не означает отсутствия. Об этих пространствах имён здесь не утверждается ничего.",
    integrationsNoCluster:
      "Подключите кластер, и здесь будет видно, что у него есть. Каждое расширение определяется запросом CRD к API-серверу, а спрашивать сейчас некого.",
    yamlNoteDefault:
      "объект в том виде, в каком его применяют: без status, ownerReferences, finalizers и полей, которые задаёт сервер",
    diffComputing: "Сравниваю…",
    diffUnavailable:
      "Не удалось сравнить. На то, что сделает «Применить», это не влияет: не получилось именно сравнение.",
    noChangesDetected: "Изменений нет",
    addRepositoryThenSearch: "Добавьте репозиторий, затем ищите в нём чарты.",
    manifestsAreAt: "Манифесты лежат в",
    inRevision: "на ревизии",
    valueHidden: "Скрыто",
    secretKeysHidden:
      "Ключи из секрета не перечислены, пока вы не включите «{toggle}».",
    noDataFound: "(данных нет)",
    notFoundRef: "(не найдено: {name}:{key})",
    allKeysFrom: "все ключи из",
    nothingToMapYet:
      "Пока нечего показывать. Полоса заполняется по мере поступления строк.",
    noLineMatchesInBuffer:
      "Ни одна строка в буфере не подходит под запрос, поэтому показывать нечего.",
    oneLineSoFar:
      "Пока одна строка, в {clock}. Показывать нечего, пока не наберётся отрезок времени.",
    allLinesWithinSpan: {
      one: "Все {count} строка уложилась в {span}: это слишком мало, чтобы делить время на срезы.",
      few: "Все {count} строки уложились в {span}: это слишком мало, чтобы делить время на срезы.",
      many: "Все {count} строк уложились в {span}: это слишком мало, чтобы делить время на срезы.",
      other:
        "Все {count} строки уложились в {span}: это слишком мало, чтобы делить время на срезы.",
    },
    allLinesAtOnce: {
      one: "Все {count} строка пришла в один и тот же момент, так что делить на срезы нечего.",
      few: "Все {count} строки пришли в один и тот же момент, так что делить на срезы нечего.",
      many: "Все {count} строк пришли в один и тот же момент, так что делить на срезы нечего.",
      other:
        "Все {count} строки пришли в один и тот же момент, так что делить на срезы нечего.",
    },
    intakeNotOnBand:
      "Приём отбросил остальные строки до буфера, поэтому на этой полоске их нет.",
    intakeNotOnMap:
      "Приём отбросил остальные строки до буфера, поэтому на этой карте их нет.",
    olderLinesDroppedAxis:
      "Более старые строки удалены, лог начинается раньше.",
    olderLinesDroppedSummary:
      "Более старые строки удалены, поэтому полоса начинается позже, чем сам лог.",
    intakeCoversKeptOnly:
      "Задан приём, поэтому здесь только оставленные им строки; остальные отброшены до буфера.",
    noLinesToShow: "Показывать нечего.",
    mixedFormatNote: "Эти контейнеры пишут лог более чем в одном формате",
    intakeDiscardNote:
      "Строки без совпадения отбрасываются, не доходя до просмотра, поэтому подсчитать их здесь нельзя",
    intakeArrivingRate:
      "; строки, оставшиеся с момента до включения приёма, приходили со скоростью {rate} в секунду",
    couldNotReadIdentities: "Не удалось прочитать удостоверения этого кластера",
    aksAddonsHint:
      "Какие поды каким удостоверением Azure могут стать, а если кластер всё ещё на нём, то и что было задано снятому с поддержки дополнению pod-identity.",
    podAsksForIdentity:
      "запрашивает удостоверение, которое не названо в его ServiceAccount",
    azureIdentityFinding1: "На нём есть",
    azureIdentityFinding2: ", поэтому webhook выдаёт ему токен, но у",
    azureIdentityFinding3: "в",
    azureIdentityFinding4: "нет аннотации",
    azureIdentityFinding5:
      ", так что токен не относится ни к какому удостоверению. Каждый вызов к Azure возвращает 401, и ничто в Kubernetes не объясняет почему.",
    azureUnreadNote:
      "Ниже нарисовано то, что ответили остальные чтения; этого среди них нет, и ничто здесь не говорит, что оно показало бы.",
    azureAccountUnreadTitle:
      "{pod} запрашивает удостоверение, но его ServiceAccount прочитать не удалось",
    azureAccountUnread:
      "Называет ли {account} в {namespace} удостоверение Azure, неизвестно: {reason}",
    readingIdentities: "Читаем удостоверения…",
    noPodCarries: "Ни у одного пода в этом кластере нет метки",
    nothingFederatingToAzure:
      ", поэтому ничто здесь не федерируется в Azure через Workload ID.",
    legacyAddonInstalled:
      " Снятое с поддержки дополнение pod-identity всё ещё установлено, его содержимое показано ниже.",
    legacyAddonNotInstalled:
      " Снятое с поддержки дополнение pod-identity тоже не установлено: этот API-сервер не обслуживает ни один из двух его видов, AzureIdentity и AzureIdentityBinding.",
    podIdentityRetired: "Pod identity, снятое с поддержки",
    podIdentityRetiredHint:
      "aad-pod-identity объявлен устаревшим в октябре 2022, заархивирован в сентябре 2023, а его дополнение для AKS вышло из поддержки в сентябре 2025. Всё это работает, пока работает; переезжать надо на Workload ID выше.",
    noAzureIdentityNamed: "Нет AzureIdentity с именем {name}",
    bindingAcceptedPrefix: "Привязка принимается, но",
    bindingAcceptedSuffix:
      " так и не создаётся, поды прекрасно работают, а каждый их вызов к Azure возвращает 403, и ничто в Kubernetes не объясняет почему.",
    namesNone: "не указано",
    noPodUsesIt: "его не использует ни один под",
    tenantMeta: " · тенант {id}",
    noPodCarriesLabel: "ни у одного пода нет метки",
    gkeIngressHint:
      "Каждое имя хоста, которое обслуживают балансировщики Google этого кластера: чем оно терминируется и что отвечает за ним.",
    unresolvedNotMissing:
      "Всё ниже, что на них ссылается, показано как неразрешённое, а не как отсутствующее. Это разные вещи, и неисправностью кластера является только одна из них.",
    ingressesWrongClassField: "Ingress просят GKE так, как GKE не читает",
    gkeReads: "GKE читает",
    gkeIgnores: "и игнорирует",
    gkeClassFieldNote:
      ". Они называют класс GKE в поле, документированном Kubernetes, не имеют аннотации и не обслуживаются ничем. YAML корректный, ни событий, ни ошибок:",
    noIngressCarries: "Ни у одного Ingress в этом кластере нет аннотации",
    orInline: "или",
    gkeControllerServesNothing:
      ", и ни один не оставлен без класса, а такие GKE тоже берёт, поэтому контроллер GKE здесь ничего не обслуживает. Его CRD всё ещё могут быть установлены, и именно из-за них страница появилась в боковой панели.",
    nothingBehindIt: "за ним ничего нет",
    pathDropped: "путь выброшен",
    certificateFailed: "сертификат не выдан",
    namesSomethingAbsent: "ссылается на отсутствующее",
    namesSomethingUnread: "ссылается на непрочитанное",
    worthALook: "стоит посмотреть",
    everyHost: "любой хост",
    anyHostNotMatched: "любой хост, не подошедший выше",
    noHttpListener: " · без HTTP-слушателя",
    staticIp: "статический IP {ip}",
    httpAndHttps: "HTTP и HTTPS",
    httpsOnly: "только HTTPS",
    nameAbsent: "{name}: отсутствует",
    nameUnread: "{name}: не прочитан",
    noFrontendConfig: "нет FrontendConfig",
    nothingTerminatesTls: "TLS никто не терминирует",
    uploadedToGoogle: "загружен в Google, не в этом кластере",
    fromSpecTls: "из spec.tls",
    containerNativeNeg: "напрямую в контейнеры (NEG)",
    throughKubeProxy: "через kube-proxy",
    gkeDefaults: "настройки GKE по умолчанию",
    noWord: "Нет",
    namedWord: "с именем",
    certificateIs: "в статусе",
    certFailedNotVisible:
      "Google не смог достучаться до {domain} через этот балансировщик, и почти всегда дело в DNS, который сюда ещё не указывает. Так и останется, пока что-нибудь не изменится: {certificate} не выберется отсюда повторными попытками.",
    certProvisioningNote:
      "Из {certificate}. Provisioning означает ожидание, а не сбой; всё, что начинается на Failed, означает остановку.",
    asksForWildcard: "просит wildcard, а Google такой не выпустит",
    wildcardNotePrefix:
      "Сертификаты под управлением Google вовсе не поддерживают wildcard-домены: до ста имён, и каждое буквальное. API-сервер принял",
    wildcardNoteSuffix:
      ", Google его никогда не выпустит, а объект вечно сообщает об обычной выдаче. Для wildcard нужен собственный сертификат или Gateway API вместе с Certificate Manager.",
    coversUnservedDomain:
      "покрывает домен, который этот Ingress не обслуживает",
    domainUnservedMid: "есть в",
    domainUnservedSuffix:
      "сертификата и ни в одном правиле этого Ingress. Google выдаёт домен, достучавшись до этого балансировщика по этому имени, а здесь на него никто не отвечает, поэтому весь сертификат остаётся невыпущенным ради домена, который никто не собирался обслуживать.",
    answersOnNothing: "ни на что не отвечает",
    httpListenerOffPrefix: "Его HTTP-слушатель выключен через",
    httpListenerOffSuffix:
      "и он не называет никакого сертификата, поэтому GKE не строит ни одного слушателя.",
    manifestDeclaresNoObjects: "В сохранённом манифесте нет объектов.",
    noShellsOpen: "Открытых оболочек нет",
    openFromPodPage: "Запустите оболочку на странице любого пода.",
    noIngressClassNamed: "В этом кластере нет IngressClass с именем {name}",
    ingressNamesNoClass:
      "Этот Ingress не указывает класс, а класса по умолчанию в кластере нет",
    nothingPickedIngressUp:
      "Этот Ingress никто не подхватил, поэтому у него нет адреса, и не будет, пока не появится контроллер этого класса.",
    clusterHasClasses: "В кластере есть {list}.",
    clusterHasNoIngressClass: "В кластере нет ни одного IngressClass.",
    ingressClassAnnotated:
      "Класс {name} задан аннотацией kubernetes.io/ingress.class: IngressClass с таким именем нет",
    ingressClaimedByAddress:
      "Контроллер, который берёт его по собственным настройкам, опубликовал его адрес; какой именно, в кластере не записано.",
    ingressClaimUnrecorded:
      "Контроллер сверяет эту аннотацию с собственными настройками, а адрес пока никто не опубликовал, поэтому неизвестно, обслуживает ли кто-нибудь этот Ingress.",
    ingressClasslessTaken:
      "В кластере установлено: {names}. По умолчанию такой контроллер берёт и Ingress без класса; так ли он настроен здесь, в кластере не записано, а адрес пока никто не опубликовал, поэтому неизвестно, обслуживает ли кто-нибудь этот Ingress",
    ingressClasslessUnread:
      "Некоторые контроллеры берут Ingress без класса по собственным настройкам, а что установлено в этом кластере, прочитать не удалось, поэтому неизвестно, обслуживает ли кто-нибудь этот Ingress",
    nothingPickedThemUp:
      "Их никто не подхватил, поэтому адреса у них нет, и не будет, пока не появится контроллер нужного класса.",
    noAddressYet:
      "Адреса пока нет: контроллер ничего не опубликовал, поэтому до этого Ingress ничего не доходит, как бы ни были написаны его правила.",
    followingPathIn: "Прослеживаем путь внутрь…",
    couldNotReadConnections: "Не удалось прочитать, что с этим связано.",
    couldNotReadIngress:
      "Не удалось прочитать Ingress {name}, поэтому всё, что ниже, для него неполно",
    couldNotReadIngressController:
      "Не удалось прочитать, какой контроллер обслуживает Ingress {name}",
    historyApiExhausted:
      "У API-сервера больше ничего нет для {target}. Чтобы читать дальше жизни пода, нужен Loki: {link}.",
    historyApiExhaustedShort: "У API-сервера больше ничего нет для {target}.",
    historyOlderThanPods: "Старше подов на экране:",
    historyVendorMayHave: "Возможно, эти строки ещё есть в {vendor}.",
    historyVendorUnreachable:
      "{vendor} не ответил: {reason}. Живой поток выше не тронут; то, что он хранит от времени до этого пода, недоступно, пока он не вернётся.",
    historyVendorFailed:
      "{vendor} не ответил: {reason}. Живой поток выше не тронут.",
    historyReadingVendor: "Читаем, что сохранил {vendor}…",
    historyUnmatchedPod:
      "{vendor} ничего не вернул для этого пода: возможно, его метки не совпадают с запросом приложения (пробовали {labels}). За последние {range} ничего не найдено.",
    historyUnmatchedWorkload:
      "{vendor} ничего не вернул для этой нагрузки: возможно, её метки не совпадают с запросом приложения (пробовали {labels}). За последние {range} ничего не найдено.",
    historyLoadedSummary:
      "из {from}, за последние {range}. Не в реальном времени: эти строки не растут, и «{follow}» до них не дотягивается.",
    notReadFault: "не удалось прочитать",
    notReadableWithAccess: "недоступно с этими правами",
    valueNotRead: "не прочитано",
    eventsNeedDefinition:
      "События запрашиваются по виду объекта, а определение, которое его называет, прочитать не удалось.",
    couldNotReadIngresses: "Не удалось прочитать Ingress этого кластера",
    albPageDescription:
      "Строка на ALB, а не на Ingress, потому что именно этот контроллер сажает несколько Ingress из разных пространств имён на один балансировщик.",
    ciliumPageDescription:
      "Каждый эндпоинт с тем, что ограничивает его входящий и исходящий трафик, политиками Cilium и NetworkPolicy, и те, которые не ограничивает ничего",
    couldNotReadCilium: "Не удалось прочитать эндпоинты и политики Cilium",
    couldNotReadCiliumBody:
      "Покрытие получается из двух списков, сведённых вместе, а один из них не вернулся, поэтому здесь нельзя сказать, до каких подов дотягивается политика.",
    readingCilium: "Читаем эндпоинты и политики…",
    ciliumNoEndpoints:
      "В этом кластере нет ни одного CiliumEndpoint. Cilium пишет по одному на каждый управляемый под, значит здесь он не управляет ни одним.",
    ciliumNoEndpointsInScope: {
      one: "В пространствах имён, на которые смотрит это окно, нет ни одного CiliumEndpoint. В кластере есть {n}, в другом пространстве имён.",
      few: "В пространствах имён, на которые смотрит это окно, нет ни одного CiliumEndpoint. В кластере их {n}, в других пространствах имён.",
      many: "В пространствах имён, на которые смотрит это окно, нет ни одного CiliumEndpoint. В кластере их {n}, в других пространствах имён.",
      other:
        "В пространствах имён, на которые смотрит это окно, нет ни одного CiliumEndpoint. В кластере их {n}, в других пространствах имён.",
    },
    crdCouldNotBeListed: "Не удалось перечислить {crd}",
    albUnreadNote:
      "Группы всё равно строятся по самим Ingress; не хватает того, что настроил для них класс.",
    readingIngresses: "Читаем Ingress…",
    albNoIngressAsksForClass:
      "Ни один Ingress в этом кластере не запрашивает класс alb, поэтому контроллер не поднял здесь ни одного балансировщика. Его CRD при этом могут быть установлены, и именно поэтому страница есть в боковой панели.",
    albSharedBody:
      "Ingress на этот ALB кладут сразу несколько пространств имён: {namespaces}. Их правила склеиваются в одного слушателя, поэтому путь, добавленный в одном пространстве имён, может перекрыть путь в другом, а сертификат, схема и WAF общие. Ничего из этого не видно со страницы отдельного Ingress.",
    albOrderClashBody:
      "{members} просят одну и ту же позицию в списке правил слушателя. Контроллер выберет один; в самих объектах не сказано какой, и правила проигравшего будут проверяться после правил другого.",
    albAsksFor: "{by} требует {value}",
    albDisagreeNote:
      "У балансировщика это значение одно. Одно из двух будет отброшено, и решает контроллер какое.",
    albNoParamsBody:
      "Класс {className} указывает на него в spec.parameters, а в кластере такого объекта нет, поэтому все умолчания, которые он должен был задать, остаются незаданными: схема, сертификат, подсети, WAF.",
    noBackend: "нет бэкенда",
    noTargetGroupBinding: "нет TargetGroupBinding",
    noLimitsDeclared:
      "В этом шаблоне не объявлены лимиты: шкала показывает то, что эти поды уже потребляли, и ничто не ограничивает, сколько они могут взять.",
    noCpuLimitDeclared:
      "В этом шаблоне не объявлен лимит CPU: шкала показывает то, что эти поды уже потребляли, и ничто не ограничивает, сколько CPU они могут взять.",
    noMemoryLimitDeclared:
      "В этом шаблоне не объявлен лимит памяти: шкала показывает то, что эти поды уже потребляли, и ничто не ограничивает, сколько памяти они могут взять.",
    noCpuLimitSet:
      "Предел CPU не задан: шкала показывает израсходованное, и ничто не мешает занять весь CPU узла.",
    noMemoryLimitSet:
      "Предел памяти не задан: шкала показывает израсходованное, и ничто не мешает занять всю память узла.",
    limitsNotKnown:
      "Лимиты этого шаблона прочитать не удалось: шкала показывает то, что эти поды уже потребляли, а ограничивает ли их что-то, неизвестно.",
    noStructuralSchema:
      "Эта версия не публикует структурную схему, поэтому API-сервер не проверяет ничего, кроме metadata объекта.",
    readyLower: "готов",
    notReadyLower: "не готов",
    noStatusYet: "статуса пока нет",
    deprecatedInline: "устарела",
    unnamedInline: "без имени",
    allInline: "все",
    portsNotExposedHint:
      "В срезе порты привязаны к портам Service по имени. Имена этих портов не совпадают ни с одним из объявленных в срезе, поэтому к ним ничего не маршрутизируется.",
    couldNotReadWhatConnects: "Не удалось прочитать, что с этим связано.",
    clusterDidNotAnswer: "Кластер не ответил.",
    noAnswerWithin: {
      one: "Кластер не ответил за {n} секунду.",
      few: "Кластер не ответил за {n} секунды.",
      many: "Кластер не ответил за {n} секунд.",
      other: "Кластер не ответил за {n} секунды.",
    },
    unknownRefused: "Кластер отказал: {message}",
    unknownFault: "Чтение не удалось: {message}",
    unknownRetry: "Прочитать ещё раз",
    unknownCopyRule: "Скопировать правило, которое попросить",
    unknownRuleCopied:
      "Role и RoleBinding, которые разрешили бы это чтение. Отдайте тому, кто выдаёт доступ.",
    inNamespaceWhere: "в пространстве имён {namespace}",
    inClusterWhere: "в кластере",
    nothingStatesEdge: "Ничто {where} не объявляет связь с этим {kind}.",
    everyWorkloadRead:
      "Прочитаны все поды, Deployment, StatefulSet, DaemonSet, Job, CronJob и Ingress {where}; ни один из них его не называет.",
    couldNotReadKind: "Не удалось прочитать этот {kind}: {error}",
    couldNotReadEvents: "Не удалось прочитать события.",
    waitsOnRefusedObject:
      "Читается через {kind} {name}, а его кластер читать не даёт.",
    ownedEventsWaitOnRefusedObject:
      "События того, чем он владеет, не показаны: кластер не даёт прочитать {kind} {name}.",
    ownedEventsWaitOnFailedObject:
      "События того, чем он владеет, не показаны: {kind} {name} не удалось прочитать.",
    waitsOnFailedObject:
      "Читается через {kind} {name}, а его не удаётся прочитать.",
    replicaSetWarningsUnread:
      "Не удалось прочитать события его ReplicaSet, а именно там пишется, почему не создаются поды.",
    jobWarningsUnread:
      "Не удалось прочитать события его Job, а именно там пишется, почему не создаются поды.",
    eventsRefusedHere: "У вас нет прав читать эти события.",
    eventsNoneReadAt:
      "Прочитано в {time}: событий пока нет. Кластер хранит события около часа.",
    ageOld: "возраст {age}",
    andMore: "и ещё {n}",
    theServiceInFront: "Service перед ним",
    theServiceEndpointsPublish: "Service, который публикует этот Endpoints",
    thisKind: "этот {kind}",
    addressesAnswering:
      "адреса, которые действительно отвечают, для каждого пода",
    itsPage: "его странице",
    metricOfLimit: "{used} / {limit} лимита ({percent}%)",
    metricRequestedNoLimit: "{used} · запрошено {requested}, без лимита",
    metricNoLimit: "{used} · без лимита",
    metricOfCapacity: "{used} из {limit} ёмкости ({percent}%)",
    metricNoCapacity: "{used} · ёмкость неизвестна",
    couldNotReadCertificates: "Не удалось прочитать сертификаты этого кластера",
    couldNotReadCertificatesBody:
      "Каждая строка на этой странице берётся из объектов cert-manager в этом API-сервере, а этот запрос не удался, поэтому список был бы догадкой, а не ответом.",
    certManagerPageHint:
      "У чего есть сертификат, что скоро истечёт и что перестало обновляться.",
    readingCertificates: "Читаем сертификаты…",
    readingIssuers: "Читаем издателей…",
    nothingAskedForCertificate:
      "cert-manager здесь работает, и никто не запросил у него сертификат.",
    noCertificateMatchesFilter:
      "Ни один сертификат, хост или издатель здесь этому не соответствует.",
    certWalkCost:
      "Цепочка под застрявшим сертификатом обрывается на последнем виде, который удалось прочитать, поэтому пропущенный в ней шаг не обязательно означает шаг, которого не было.",
    issuersUnknownCost:
      "Поэтому здесь нельзя сказать, есть ли в кластере издатель: список пуст из-за неудавшегося чтения, а не потому, что в нём ничего нет.",
    issuersPartialCost:
      "Поэтому здесь только то, что удалось прочитать, и отсутствие издателя в списке не значит, что его не существует.",
    couldNotBeListed: "не удалось перечислить",
    nothingServingCertificate:
      " Этот сертификат никто не отдаёт, и он всё равно обновляется по расписанию.",
    routingCrdMayMount:
      " Его всё ещё может монтировать какой-нибудь CRD маршрутизации: приложение читает Ingress, а Traefik IngressRoute и Istio Gateway им не являются. Так что это лишь то, что было проверено, а не вердикт.",
    servingLabel: "Обслуживает",
    namesLabel: "Имена",
    renewsLabel: "Обновится",
    attemptsLabel: "Попытки",
    noneInTheSpec: "в spec не указаны",
    noneNamed: "не указан",
    secretDoesNotExistYet:
      "ещё не существует, так что отдавать TLS из него нечему",
    whatItIsWaitingOn: "Чего он ждёт",
    certNeverIssued: "Этот сертификат ни разу не был выпущен",
    certNotRenewing: "Этот сертификат не обновляется",
    issuerRefusing: "Этот издатель отказывает",
    everyNamespace: "все пространства имён",
    noCertificateNamesIt: "его не называет ни один сертификат",
    healthySigningNothing:
      "Он в порядке, но его не называет ни один Certificate, поэтому он ничего не подписывает.",
    noneLower: "нет",
    clusterIpHeadless: "None (без виртуального IP)",
    clusterIpHeadlessWhy:
      "clusterIP: None. У headless-сервиса нет виртуального IP: его DNS-имя отвечает адресами самих подов.",
    notEvaluatedLower: "не вычислено",
    notReportedLower: "не сообщено",
    printerNotReported:
      "У объекта ещё нет status, поэтому контроллер не сообщил {column}.",
    shellEndedPodGone: "Оболочка завершена: Pod удалён.",
    printerNotEvaluated:
      "Приложение не умеет вычислять JSONPath этой колонки, поэтому значение не прочитано: {expression}",
    noLower: "нет",
    couldNotReadRouting: "Не удалось прочитать маршрутизацию этого кластера",
    routingRequestFailed:
      "Каждый маршрут на этой странице задан объектом Ingress в API-сервере, а запрос к нему не удался: таблица была бы догадкой, а не ответом.",
    nginxPageDescription:
      "Что обслуживает этот контроллер, куда идёт каждое имя хоста и что на самом деле делают его аннотации.",
    readingRoutingTable: "Читаем таблицу маршрутизации…",
    restOnNodeHint:
      "Наведите на узел, чтобы подсветить всё в одном ребре от него. Хост ведёт к своим маршрутам, Service ведёт на свою страницу. Каждая линия означает, что один объект называет другой.",
    nginxRunningNothingRoutes:
      "ingress-nginx здесь работает, но к нему ничего не направлено.",
    nginxNoIngressClaimsClass:
      "Ни один Ingress в этом кластере не называет IngressClass, который забирает себе этот контроллер. Ingress, называющий класс, который никто не обслуживает, остаётся корректным YAML без событий и без ошибок и просто никогда не обслуживается; обычно так выходит, когда рядом с уже установленным контроллером ставят второй.",
    checkingWhatIsBehind: "смотрим, что за ними…",
    noHostServiceObjectMatches:
      "Ни один хост, service или объект здесь не подходит.",
    anyHost: "любой хост",
    toTarget: "на",
    noServiceBackend: "нет service",
    notAService: "не Service",
    skippedByTraefik: "Traefik его пропускает",
    canaryWhenHeader: "canary · когда {header}",
    canaryAlways: "всегда",
    canaryCookie: "canary · cookie {cookie}",
    canaryNoWeight: "вес не задан, поэтому сюда ничего не идёт",
    theRest: "остальное",
    pathThroughOn: "путь через {path} на {name}",
    tlsTerminatedHere: "TLS терминируется здесь",
    noTlsHere: "здесь без TLS",
    behaviourSetHere: "поведение задано здесь",
    shownRawBelow: "ниже показано как есть",
    apiObjectNotService: "объект API, а не Service",
    readingEndpoints: "читаем Endpoints",
    endpointsUnread: "Endpoints не прочитаны",
    behindUnread: "что за ними, прочитать не удалось: {why}",
    servedUnder: "сертификат из",
    servedUnderDefault:
      "сертификат контроллера по умолчанию: {secret} не существует",
    servedUnderPicked:
      "сертификат выбирает nginx (свой по умолчанию, если хост не покрыт ни одним из перечисленных Secret): ни один блок tls не называет Secret для этого хоста",
    rawNginxConfig: "Сырая конфигурация nginx, вставляется как есть",
    shownAsWritten: "Показано как написано",
    andMoreOpenRow: "и ещё {n}: откройте строку",
    noNginxAnnotations:
      "Ни на одном Ingress, который обслуживает этот контроллер, нет аннотаций nginx. Все маршруты обслуживаются со значениями контроллера по умолчанию, они перечислены на вкладке «Общие настройки».",
    annotationsDescription:
      "Что делает каждая, и рядом ключ, из которого она прочитана. Те, которые приложение не пересказывает, так и говорят и печатают значение.",
    wrongParaphraseNote:
      "Неверный пересказ правила маршрутизации хуже аннотации, которую никто не прочитал: на этот раз ему поверили.",
    readingController: "Читаем контроллер…",
    noGlobalNginxSettings: "В этом кластере нет общих настроек nginx.",
    controllerNamesNoConfigMap:
      "Контроллер не называет ни одного ConfigMap, поэтому все настройки берутся из его собственных значений по умолчанию.",
    settingsEveryRouteTitle: "Настройки, действующие на все маршруты",
    settingsEveryRouteDescription:
      "ConfigMap, с которым был запущен контроллер. Ключ, заданный здесь, меняет поведение сразу всех хостов на вкладке «Маршруты», если только Ingress не переопределит его одноимённой аннотацией.",
    namedInConfigmapFlagPre: "указан во флаге ",
    namedInConfigmapFlagPost:
      " самого контроллера: это единственное место в кластере, где сказано, какой ConfigMap глобальный.",
    configMapEmptyDefaults:
      "Он пуст, поэтому каждая настройка берётся из значений контроллера по умолчанию.",
    ingressMayOverride:
      "Ingress может переопределить её одноимённой аннотацией",
    theControllerTitle: "Сам контроллер",
    theControllerDescription:
      "Где на самом деле разбирают проблему nginx: его собственные поды и его собственные логи.",
    classesItClaims: "Классы, которые он забирает",
    classesItClaimsDescription:
      "Ingress, называющий класс, который никто не забирает, остаётся корректным YAML без событий и без ошибок и просто никогда не обслуживается.",
    nginxClaimsNoClass:
      "ingress-nginx работает, но не забирает ни одного IngressClass, поэтому ни один Ingress в этом кластере не может дойти до него по классу.",
    clustersDefault: "по умолчанию для этого кластера",
    startedWithFlag:
      "Запущен с {flag}: именно эту строку он ищет в IngressClass.",
    staticConfiguration: "Статическая конфигурация",
    staticConfigurationDescription:
      "Флаги, с которыми запущен процесс. В API-сервере их нет, поэтому они читаются из самой нагрузки.",
    fieldTooManyValues:
      "имеет более {n} различных значений, их слишком много для списка. Введите нужное и нажмите Enter.",
    noValueMatches: "Ни одно значение {key} не подходит под «{query}».",
    nothingBufferedYet:
      "В буфере пока пусто. Поля появятся по мере поступления строк.",
    noFieldMatches:
      "Ни одно поле не подходит под «{query}». Enter выполнит поиск по тексту.",
    showingMostCommon:
      "Показано {n} самых частых. Введите текст, чтобы сузить.",
    noStructuredFields:
      "В этих строках нет структурированных полей, только уровень и контейнер.",
    readingCertificate: "читаем сертификат…",
    doesNotCover: "не покрывает {names}",
    certNoNames: "имён нет, он ничего не обслуживает",
    certValidFromTo: "с {from} по {to}",
    certNotCoveredNote:
      "{names}: браузер откажет в имени, которого нет в сертификате",
    notProvisionedYet: "ещё не выделен",
    notBoundNothingSatisfied: "не привязана: заявку никто не удовлетворил",
    clusterDefault: "по умолчанию для кластера",
    noClassOnPurpose: "нет: привязывается только к PersistentVolume без класса",
    noAccessModes: "режимов доступа нет",
    noVolumeBound: "том не привязан",
    defaultClassBadge: "класс по умолчанию",
    claimsUseThisClass: "да: заявки без класса попадают сюда",
    expansionAllowed: "разрешено",
    expansionNotAllowed: "запрещено: заявки не могут вырасти",
    mountFrom: "из",
    readOnly: "только для чтения",
    seeWhereReadFrom: "Посмотреть, откуда он прочитан",
    unscheduled: "не назначен на узел",
    spotNodeNote:
      "Облако может забрать этот узел в любой момент. Вытеснение здесь предусмотрено, это не сбой.",
    sessionAttachedTo: "сессия подключена к {container}",
    startedInParallel: "Запускаются параллельно",
    startedInOrder: "Запускаются по очереди, по одному",
    noGoverningService: "нет: у подов нет постоянного DNS-имени",
    noMatchingRunningPods: "Других запущенных подов с такими же метками нет",
    couldNotReadCrds: "Не удалось прочитать CRD этого кластера",
    crdScanLabel: "список установленных расширений",
    crdDetectionFailed:
      "Каждое расширение здесь определяется запросом к API-серверу о CustomResourceDefinition, которые оно ставит, а этот запрос не удался, так что список был бы догадкой, а не ответом.",
    couldNotLookForExtensions: "Кластер не сказал, что установлено",
    couldNotLookWhy:
      "Расширения определяются по их CustomResourceDefinition, а у этой учётной записи нет прав их смотреть. Что-то вполне может быть установлено, но этот экран не может этого сказать.",
    nothingInstalledKnown:
      "Не установлено ничего, чем это приложение умеет пользоваться",
    everyExtensionOptional:
      "Кластер работает ровно так же: любое расширение здесь необязательно, и ни одно из них не нужно, чтобы читать под.",
    lookedForExtensions:
      "Искали {list}, спрашивая у API-сервера их CRD. Ни одного из них в этом кластере нет.",
    listAnd: "и",
    gives: "Даёт",
    wouldGive: "Дал бы",
    asking: "запрашиваем…",
    looking: "ищем…",
    detected: "найден",
    couldNotTell: "не удалось определить",
    notInstalled: "не установлен",
    notConfigured: "не настроен",
    connected: "подключён",
    installedButUnreadable:
      "Он установлен, но его объекты не удалось прочитать: {reason}",
    readingWhatVendorKept: "Читаем то, что {vendor} сохранил за время работы.",
    noLiveLineVendorKept:
      "Живой линии здесь нет. Это то, что {vendor} сохранил за время работы.",
    vendorNothingInWindow:
      "У {vendor} на этом интервале тоже ничего нет. Возьмите интервал длиннее, либо всё работало до того, как он начал наблюдать.",
    noContextsInKubeconfig: "В kubeconfig нет контекстов.",
    noNamespacesVisible:
      "На этом кластере не видно ни одного пространства имён.",
    namespacesListing: "Читаем список пространств имён…",
    namespacesRefused:
      "Список пространств имён здесь недоступен. Введите то, к которому у вас есть доступ.",
    namespacesUnread:
      "Не удалось получить список пространств имён. Введите нужное.",
    notANamespaceName:
      "«{query}» не может быть пространством имён: только строчные латинские буквы, цифры и дефис, не длиннее 63 символов.",
    serving: "обслуживает",
    noValuesSet:
      "# Значения не заданы: применяются значения чарта по умолчанию.",
    noStoredManifest: "# Релиз не сохранил манифест.",
    fluxManagedRelease:
      "Этот релиз управляется через HelmRelease Flux CD. Его spec, status и история согласования хранятся в самом custom resource.",
    helmCliMissing: "Helm CLI не найден, поэтому откат и удаление недоступны.",
    readingHistory: "Чтение истории…",
    typeToSearchAll:
      "Начните печатать, чтобы искать во всех подключённых кластерах.",
    typeToSearchContext: "Начните печатать, чтобы искать в {context}.",
    connectOrBang:
      "Подключитесь к кластеру или введите !, чтобы искать в другом.",
    noMatchesInline: "нет совпадений",
    selectPodForLogs: "Выберите под, чтобы посмотреть логи",
    noBackends: "Бэкендов нет: за этим Service сейчас ничего нет.",
    noPortsInSubsets:
      "Ни в одном наборе нет портов, поэтому до бэкендов выше, если они есть, не достучаться.",
    noPortsDeclared:
      "Порты не объявлены, поэтому этот Service не принимает трафик, и до подов, которые он выбирает, ничего не доходит.",
    readyOne: "Готов",
    notReadyOne: "Не готов",
    noneDeclared: "не объявлена",
    noneInline: "нет",
    addressNoController:
      "нет: его класс никто не обслуживает, и назначить адрес некому",
    pendingInline: "ожидается",
    nodesNotListedForTrends:
      "Не удалось получить список узлов, поэтому графики рисовать не на чем.",
    helmCliNotFound: "Helm CLI не найден",
    helmCliChecking: "Проверяем, есть ли helm CLI…",
    searchingCharts: "Ищем по репозиториям…",
    couldNotSearchCharts: "Не удалось поискать «{keyword}» по репозиториям.",
    noChartsMatch: "Ни один чарт не подходит под «{keyword}».",
    couldNotReadRepositories: "Не удалось прочитать список репозиториев.",
    helmWriteOpsNeedCli:
      "Релизы и их подробности по-прежнему читаются через API Kubernetes. Для установки, обновления, отката, удаления и работы с репозиториями нужен CLI.",
    helmLookedIn: "Где искали: {paths}",
    getOneRunning: "Как поднять кластер",
    dockerDesktopHint: "включите Kubernetes в его настройках",
    localClusterHint: "локальный кластер одной командой",
    haveOneElsewhere: "Кластер уже где-то есть?",
    pointAtConfigHint: "укажите его файл конфигурации",
    lookedAt: "Искали в",
    readingWhatServicePublishes: "Читаем, что публикует этот Service…",
    couldNotReadWhatServicePublishes:
      "Не удалось прочитать, что публикует этот Service:",
    publishedUnread: "Не удалось прочитать, что публикует этот Service.",
    revisionsUnread: "Не удалось прочитать ReplicaSet этого Deployment.",
    helmReleaseChanged:
      "Релиз изменился или его не удалось прочитать. Перед обновлением проверьте текущую ревизию.",
    helmHistoryUnread: "Не удалось прочитать историю этого релиза.",
    noAnswer: "нет ответа",
    registeredByHand: "добавлен вручную",
    stillReading: "Всё ещё читаем {label} в {scope}",
    narrowerIsFaster:
      "Большой кластер быстрее отвечает на узкий вопрос: одно пространство имён читается одним списком, а не несколькими.",
    readDeadline: "Чтение {label} в {scope} не уложилось в {seconds} с.",
    readDeadlineHint:
      "Кластер не ответил вовремя. Так отсюда выглядит большой кластер, и это не поломка, в которую стоит повторять запрос: выход в более узком вопросе.",
    stillReadingCluster: "Всё ещё читаем {label}",
    readDeadlineCluster: "Чтение {label} не уложилось в {seconds} с.",
    couldNotReadCluster: "Не удалось прочитать {label}.",
    noneInCluster: "В кластере нет объектов: {label}.",
    couldNotReadInScope: "Не удалось прочитать {label} в текущей области.",
    staleRows:
      "Не удаётся прочитать {label}. Строки ниже получены в {time}, при последнем успешном чтении.",
    deliveryCouldNotCheck: "Не удалось проверить, кто доставил эти объекты.",
    watchLiveListFailing:
      "Строки приходят из открытого наблюдения, оно по-прежнему работает. Свежий список ({label}) прочитать не удаётся.",
    staleObject:
      "Не удаётся прочитать {label}. Ниже показано то, что получено в {time}, при последнем успешном чтении.",
    couldNotReadInNamespace: "Не удалось прочитать {label} в {namespace}.",
    noneWhereAnswered: "В {namespaces} ничего не найдено: {label}.",
    gwNoRoutesOfKindsRead:
      "Среди видов, которые удалось прочитать, маршрутов нет.",
    readDeadlineShort: "Чтение {label} не уложилось в {seconds} с.",
    containerTerminated: "Контейнер завершил работу · {detail}",
    podNotFound: "Pod не найден",
    noShellOn: "В {target} нет оболочки.",
    shellRefused:
      "Этому пользователю нельзя открыть оболочку в {target}: pods/exec запрещён.",
    shellExited: "Оболочка в {target} завершилась.",
    noLongerAvailable: "{target} больше недоступен.",
    nothingLeftToAttachTo: "Подключаться уже не к чему",
    logNotKept:
      "На узле этого лога {container} больше нет: среда выполнения его удалила. Получить его неоткуда, ответит тот же узел.",
    noPreviousRunOf:
      "Предыдущего запуска {container} нет: он не перезапускался.",
    containerNotStarted:
      "{container} ещё не стартовал, поэтому сказать ему пока нечего.",
    streamEndedGone: "Поток закончился: {pod}/{container} больше нет.",
    streamEndedRestarting:
      "Поток закончился: {pod}/{container} перезапускается, новый запуск не отслеживается.",
    streamLost: "Поток логов от {pod}/{container} потерян.",
    streamRefused:
      "Кластер не дал прочитать лог {pod}/{container}: этому пользователю pods/log запрещён.",
    kubeletHoldingAt: "kubelet удерживает его в состоянии",
    itExited: "Завершился",
    intakeStillSet:
      "Приём всё ещё включён: переподключение продолжит с этого момента, и пропущенное потоком назад не подтянется.",
    nothingToReconnectTo: "Переподключаться уже не к чему",
    nodeStoppedFollowing: "Узел перестал следить за логом {pod}/{container}.",
    stillRunningUnfollowed:
      "{container} по-прежнему работает, но новые строки сюда не попадут, пока вы снова не начнёте следовать за логом.",
    nodeSaid: "Узел сообщил: {said}",
    installedByRelease: "Установлено релизом Helm {name}",
    conditionIs: "{type}: {status}",
    releaseNotRead: "не удалось прочитать",
    gwRowControllerConfigured: "отвечает по настройкам своего контроллера",
    gwControllerConfiguredSay:
      "backendRefs нет: отвечает контроллер этого маршрута",
    gwControllerConfiguredTitle: "Настройки, которые это приложение не читает",
    bufferHoldsNewest:
      "Буфер хранит последние {count}; того, что было раньше, здесь больше нет.",
    bufferHoldsKeptAndNewest:
      "Буфер хранит замороженный интервал и последние {count} вокруг него; остального здесь больше нет.",
    linesDroppedAroundKeptAxis:
      "Строки удалены вокруг замороженного интервала, и лог отсюда идёт с разрывом.",
    linesDroppedAroundKeptSummary:
      "Строки удалены вокруг замороженного интервала, поэтому рядом с ним у полосы разрыв.",
    repeatsOnNote:
      "Включены «Повторы»: строка, которая отличается от предыдущей только числами, временем и идентификаторами, сворачивается в неё.",
    matchedIn: "совпадение в {fields}",
    matchedOutsideMessage:
      "совпадение вне сообщения, видно в режиме «Как есть»",
    nothingMatchedFor: "Ничего не совпало с {terms} уже {span}.",
    intakeNarrowNote:
      "Поток подключён и читает. Это узкий фильтр приёма, а не остановка лога.",
    openedOn: "Открыт только контейнер",
    openedOnAloneInit:
      ": под застрял в init, поэтому после него никто не написал ни строки.",
    linesOfFailedRun: "Это строки упавшего запуска, а не текущего.",
    showingRunOf: "Показан запуск контейнера",
    thatFailedNotCurrent:
      ": это упавший запуск, а не текущий. Контейнер с тех пор перезапустился, а текущий запуск ещё ничего не напечатал.",
    ranBeforePodStarted:
      "работали до старта пода и на минуты старше всего остального здесь, поэтому вынесены отдельно, а не вперемешку в начало буфера.",
    reading: "Читается",
    aSidecar: "sidecar",
    anInitContainer: "init-контейнер",
    itFinished: "Он завершился",
    soLogIsComplete: ", поэтому этот лог полон и больше не вырастет.",
    noEarlierRunOf: "Более раннего запуска нет у",
    chipLogNotKept: "лога нет",
    chipNoEarlierRun: "раньше не запускался",
    chipEnded: "закончился",
    chipNotStarted: "не стартовал",
    chipLost: "потерян",
    chipRefused: "отказано",
    chipNotFollowed: "не отслеживается",
    chipRestarting: "перезапускается",
    noneHasRestarted:
      ": ни один из них не перезапускался, значит, до текущего запуска ничего нет.",
    notStartedYetOf:
      "Ещё не стартовали: {names}. Каждый начнёт читаться, как только стартует.",
    everyContainerHidden: "Все контейнеры скрыты.",
    noLineMatchesQuery: "Ни одна строка не подходит под запрос.",
    filteringLines: {
      one: "Фильтрую {count} строку…",
      few: "Фильтрую {count} строки…",
      many: "Фильтрую {count} строк…",
      other: "Фильтрую {count} строк…",
    },
    nothingLeftToShow: "Показывать больше нечего.",
    noOutputYet: "Вывода пока нет.",
    previousRunWroteNothing: "Предыдущий запуск ничего не записал.",
    streamAttachedNothingWritten:
      "Поток подключён; с момента старта этих контейнеров ничего не записано.",
    intakeKeptNone: "Ни одной строки пока не оставлено.",
    streamAttachedIntake:
      "Поток подключён; фильтр приёма отбрасывает неподходящие строки по мере поступления.",
    bufferCleared: "Буфер очищен.",
    streamAttachedNothingSince:
      "Поток подключён; с тех пор ничего не записано.",
    notStreaming: "Чтение не идёт.",
    useStreamControl: "Подключитесь кнопкой потока на панели инструментов.",
    noPodsForJob: "У этой задачи нет подов",
    noEventsForClaim: "Для этой заявки нет событий",
    noLabels: "Меток нет",
    noKeys: "Ключей нет",
    clusterLocal: "локальное время кластера",
    endpointsByHand: "нет: эндпоинты ведутся вручную",
    anythingUnmatched: "всё, что не совпало",
    noRulesNoBackend: "Ни правил, ни бэкенда по умолчанию",
    listsNoAddress: "Адресов в нём нет",
    notBoundValue: "не привязан",
    notAllowed: "не разрешено",
    nothingReportedYet: "Пока ничего не сообщено",
    noSpec: "Спецификации нет",
    unlimited: "без ограничения",
    noAnnotations: "Аннотаций нет",
    noFinalizers: "Финализаторов нет",
    noOwner: "У объекта нет владельца: он создан напрямую.",
    noConditions: "Условий нет",
    noEventsForObject: "Событий для этого объекта нет",
    noEventsInNamespace: "В этом пространстве имён событий нет",
    eventsReadShort:
      "Чтение остановилось раньше конца событий этого пространства имён, поэтому это самые новые из прочитанных, но не обязательно последние: более нового события здесь может не быть.",
    eventsFeedReadShort:
      "Чтение остановилось раньше конца здешних событий, поэтому это самые новые из прочитанных, но не обязательно последние: более нового события здесь может не быть.",
    eventsOfEveryObjectIn:
      "События всех объектов в пространстве имён {namespace}, а не только о самом Namespace.",
    noEventsUnprovisioned:
      "Событий пока нет: ни один provisioner не взял этот claim в работу.",
    nothingScheduled: "ничего не запланировано",
    scaledToZero: "масштабирован до нуля",
    deliveryFilterMatchesNothing: "В списке нет строк со значением «{filter}».",
    filtersMatchNothing:
      "Ни одна из прочитанных строк не проходит фильтры выше.",
    clearFilters: "Сбросить фильтр",
    noResourcesInScope: "В текущей области нет объектов этого типа.",
    nothingMatches: "Ничего не найдено по запросу",
    notAllSearched:
      "Прочитана только часть списка: искомое может быть среди ещё не прочитанных строк.",
    searchedColumns: "Искали в столбцах: {columns}.",
    noDataKeys: "Ключей данных нет",
    nothingBelongsToObject: "Этому объекту не принадлежит ничего такого рода.",
    deploymentHasNoReplicaSets: "У этого Deployment нет ни одного ReplicaSet",
    cronJobNotRunYet: "Этот CronJob ещё не запускался",
    noPodsForWorkload: "У этой нагрузки нет подов",
    kindHoldsNoKeys: "В {kind} нет ключей",
    kindHasNoPods: "У {kind} сейчас нет подов",
    revisionHasNoPods: "У этой ревизии сейчас нет подов",
    noPodsSuperseded: "Подов нет: эту ревизию сменила ревизия {revision}.",
    noPodsScaledToZero: "Подов нет: Deployment масштабирован до нуля.",
    noConditionsReplicaSet:
      "Этот ReplicaSet ничего не сообщил: условие появляется, только когда он не может создать под.",
    noSelectorDaemonSet:
      "Селектора нет, поэтому этот DaemonSet ни с чем не совпадает",
    noSelectorService: "Селектора нет: этот Service не выбирает поды по меткам",
    noParameters:
      "Параметров нет: provisioner использует свои значения по умолчанию.",
    noLabelsOnNode:
      "На этом узле нет меток, даже набора kubernetes.io/*, который регистрирует kubelet; обычно это значит, что объект не был прочитан.",
    noneInScope: "в этой области нет",
    noneWhereRead: "нет там, где удалось прочитать",
    nothingBroken: "ничего не сломано",
    nothingRunning: "ничего не запущено",
    nothingRunningShort: "ничего",
    usageMetricsNotRead:
      "Не удалось прочитать CPU и память из metrics-server, поэтому сколько это потребляет, неизвестно.",
    fullnessNotRead:
      "Не удалось прочитать заполненность томов, поэтому известны только их объявленные размеры.",
    trafficNotRead: "Не удалось прочитать сетевой трафик из {vendor}: {reason}",
    usagePodsNotRead:
      "Потребление суммируется по подам этого {kind}, а их прочитать не удалось, поэтому сколько они потребляют, неизвестно.",
    usageIdleNote:
      "Потребление суммируется по запущенным подам, а metrics-server ничего не хранит о завершившемся поде, поэтому линии нет вовсе, а не линия на нуле.",
    usagePodEndedNote:
      "Под завершился, а metrics-server ничего не хранит о завершённых подах, поэтому линии нет, а не линия на нуле.",
    usagePodNotRunningNote:
      "Ни один его контейнер сейчас не запущен, поэтому metrics-server нечего замерять: линии нет, а не линия на нуле.",
    usageWorkloadNotRunningNote:
      "Ни в одном из его подов сейчас не работает контейнер, поэтому metrics-server нечего измерять: линии нет, а не линия на нуле.",
    usageNoPodsNote:
      "Потребление суммируется по запущенным подам, поэтому линии нет вовсе, а не линия на нуле.",
    kindScaledToZero: "{kind} масштабирован до нуля.",
    kindNoPodsRunning: "Ни один под этого {kind} не запущен.",
    daemonSetNoNodeMatches:
      "Ни один узел не подходит этому DaemonSet, поэтому подов он не разместил.",
    cronJobSuspended: "Этот CronJob приостановлен, поэтому запусков не будет.",
    cronJobNoRunInFlight:
      "Сейчас не выполняется ни одного запуска этого CronJob.",
    cronJobRunRefused:
      "У текущего запуска {run} нет подов: API-сервер отказывается их создавать.",
    cronJobRunNoPod: "У текущего запуска {run} пока нет работающего пода.",
    cronJobRunsNoPod:
      "Запуск этого CronJob идёт, но ни один его под не работает.",
    jobFinished: "Этот Job завершён.",
    jobNoPodRunningFailed:
      "Ни один под этого Job не запущен, а последний завершился с ошибкой.",
    jobNoPodRunning: "Ни один под этого Job не запущен.",
    noPodsToReadLogs:
      "У этого Deployment нет подов, из которых можно читать логи.",
    podMountsNothing: "Этот под не монтирует ничего своего.",
    noContainersInSpec:
      "В этой спецификации нет контейнеров: смотреть нечего, и ни образ, ни пробу читать неоткуда.",
    noEnvVarsMatchFilter:
      "Ни одна переменная окружения не подходит под выбранный фильтр",
    nothingReadForService: "Для этого Service ничего не прочитано.",
    servicePublishesNothing:
      "Этот Service не публикует ни одного адреса, так что до него ничего не доходит.",
    noSchemaInfo: "Сведений о схеме нет.",
    noContextNeedsPlugin: "Ни одному контексту не нужен плагин аутентификации.",
    noneRead: "Ничего не прочитано.",
    fileNamesNoContexts: "В этом файле не назван ни один контекст",
    fileNamesNoContextsBody:
      "Файл выше разобран, и подключаться в нём не к чему. Либо это не тот kubeconfig, который вы имели в виду, либо контексты в него так и не записали. Укажите приложению другой файл, чтобы проверить.",
    configWillNotParse: "Файл конфигурации не удалось прочитать",
    configWillNotParseSub:
      "Посмотрите ошибку ниже, затем перечитайте конфигурацию или выберите другой файл.",
    configHasNoClusters: "В файле конфигурации нет кластеров",
    configHasNoClustersSub:
      "Файл прочитан, но в нём нет контекста для подключения.",
    notConnectedYet: "Вы ещё не подключены к кластеру",
    noKubeconfigFound: "На этой машине не найдено конфигурации кластера.",
    noClusterIsConnected: "Кластер не подключён",
    kindReadFromCluster:
      "{kind} читаются из кластера, а это окно пока ни к одному не подключено.",
    notOnClusterYet: "Это окно пока не подключено к кластеру.",
    kubeconfigListsNoClusters: "В вашем kubeconfig кластеров тоже нет.",
    noActionMatches: "Нет действий по запросу «{query}».",
    noClusterMatchesNeedle:
      "Ни один кластер в kubeconfig не отзывается на «{needle}».",
    noMatchesYet:
      "Совпадений пока нет: ответили {answered} из {total} кластеров.",
    stillSearchingFor: "Имена по запросу «{query}» ещё читаются…",
    nothingToOpenYet: "Пока нечего открывать: имена ещё читаются.",
    recentItemsUnread: "Не удалось прочитать историю недавних объектов.",
    catalogUnread:
      "Не удалось прочитать виды ресурсов. Некоторые списки могут отсутствовать.",
    catalogRefreshFailed:
      "Не удалось обновить виды ресурсов. Предыдущий список скрыт.",
    searchInterrupted:
      "Получение результатов поиска прервалось. Повторите поиск.",
    searchRetrying: "Часть результатов не пришла. Повторяем поиск…",
    chooseHitAgain: "Выбранный результат изменился. Выберите объект ещё раз.",
    opensWhenReady:
      "Enter запомнен. Если найдётся точное совпадение, откроется объект. Иначе откроется выбранный раздел.",
    opensWhenRead:
      "Enter запомнен. Когда поиск завершится, откроется первый подходящий объект.",
    incompleteInline: "поиск выполнен не полностью",
    searchIncomplete:
      "Поиск по запросу «{query}» выполнен не полностью. Среди непроверенных объектов могут быть совпадения.",
    searchTimedOut:
      "При поиске «{query}» не удалось вовремя прочитать часть видов ресурсов. Повторите поиск.",
    noOpenableMatches:
      "По запросу «{query}» найдены объекты, которые здесь нельзя открыть.",
    nothingSearchedNoCluster:
      "Поиск не выполнялся: ни один кластер ещё не подключён.",
    nothingSearchedAnywhere:
      "Поиск не выполнен: ни на одном кластере здесь он не завершился.",
    nothingMatchesOnSearched:
      "Объектов по запросу «{query}» нет на {answered} из {total} кластеров, где шёл поиск.",
    nothingMatchesQuery: "По запросу «{query}» ничего не найдено.",
    nothingMatchesInReadable:
      "В тех видах ресурсов, что удалось прочитать, объектов по запросу «{query}» нет.",
    nothingMatchesInReadableIn:
      "В {scope} объектов по запросу «{query}» нет в тех видах ресурсов, что удалось прочитать.",
    noHelmHistory: "Истории нет: Helm не хранит её для этого релиза.",
    nothingRoutesThroughController:
      "Через этот контроллер ничего не проходит, поэтому рисовать нечего.",
    noIntegrationByName: "Интеграции с таким именем нет",
    noIntegrationByNameBody:
      "В приложении нет страницы для «{slug}». Название могло измениться, либо ссылка из более новой версии.",
    integrationCannotTell: "Не удалось определить, установлен ли {name}",
    integrationNotInstalled: "{name} не установлен в этом кластере",
    integrationNotInstalledBody:
      "Его CustomResourceDefinition нет на этом API-сервере, поэтому странице нечего читать. Любое расширение необязательно, кластер работает ровно так же, как сейчас.",
    integrationNotConnected: "{name} не подключён",
    connectVendorLink: "Подключить {name}",
    integrationNotConnectedBody:
      "Он работает по адресу, который вы задаёте приложению и который хранится для каждого кластера. Укажите адрес, и страница оживёт.",
    noProfilesGcp:
      "Профилей нет, поэтому используются Application Default Credentials.",
    noProfilesAzure:
      "Профилей нет, поэтому используются учётные данные az login по умолчанию.",
    noCrdsInCluster: "В этом кластере нет ни одного CustomResourceDefinition.",
    crdNoInstances: "CRD установлен, но ни один {kind} ещё не создан.",
    crdNoInstancesInNamespace:
      "CRD установлен, но в {namespace} ещё не создан ни один {kind}.",
    nothingManagesSecret:
      "В этом пространстве имён этим Secret никто не управляет, поэтому сам он не обновится, и заменяет его тот, кто положил сюда сертификат.",
    gwClassBlind: "GatewayClass: отсюда не прочитать",
    gwClassNoGateway: "GatewayClass: неизвестен, самого Gateway нет",
    gwClassMissingSay: "Класс {name} не существует",
    gwClassMissingShort: "класс {name} не существует",
    gwClassMissingTitle: "GatewayClass с именем {name} нет",
    gwClassMissingBody:
      "Gateway называет класс, который не установлен. Ни один контроллер его не запрограммирует, поэтому всё, что идёт через этот шлюз, не работает, пока класс не появится или Gateway не назовёт существующий.",
    gwClassUnclaimedSay: "Класс {name} никто не заявил",
    gwClassUnclaimedShort: "класс {name} никто не заявил",
    gwClassUnclaimedTitle: "Ни один контроллер не принял {name}",
    gwClassRefusedBody:
      "{said}. Всё через этот шлюз мертво, пока контроллер не заявит класс.",
    gwClassSilentBody:
      "Класс называет контроллер {controller}, и никто за него не ответил. Обычно контроллер не установлен или не запущен. Всё, что идёт через этот шлюз, не работает, пока он не ответит.",
    gwClassClaimedSay: "Класс {name} заявлен контроллером {controller}",
    gwGatewayBlind: "Gateway {name}: отсюда не прочитать",
    gwSetsUnreadSay: "Не удалось понять, к какому Gateway относится {name}",
    gwSetsUnreadTitle: "Объекты ListenerSet прочитать не удалось",
    gwSetsUnreadBody:
      "Этот маршрут привязан к ListenerSet, а к какому Gateway относится набор, записано на нём самом. Получить их список не вышло: отказ в правах либо ошибка. Значит, назвать Gateway отсюда нельзя, а это не то же самое, что его нет.",
    gwClusterSaid: "Кластер ответил: {said}",
    gwGatewayMissingSay: "Gateway {name} не существует в {namespace}",
    gwGatewayMissingShort: "{name} не существует",
    gwGatewayMissingTitle: "parentRef называет Gateway, которого нет",
    gwGatewayMissingBody:
      "Принять этот маршрут некому. Обычно это опечатка в имени или пространстве имён, либо Gateway удалили после того, как маршрут был написан.",
    gwSetMissingSay: "ListenerSet {name} не существует в {namespace}",
    gwSetMissingWord: "ListenerSet нет",
    gwSetMissingTitle: "parentRef называет ListenerSet, которого нет",
    gwSetMissingBody:
      "Принять этот маршрут некому. Обычно это опечатка в имени или пространстве имён, либо ListenerSet удалили после того, как маршрут был написан.",
    gwSetGatewayMissingSay:
      "ListenerSet {set} называет Gateway {name}, которого нет в {namespace}",
    gwSetGatewayMissingTitle: "ListenerSet называет Gateway, которого нет",
    gwSetGatewayMissingBody:
      "Маршрут попадает в свой Gateway через этот ListenerSet, а parentRef самого набора называет Gateway, которого в кластере нет. Обычно это опечатка в parentRef набора, либо Gateway удалили после того, как набор был написан.",
    gwNotProgrammedSay: "Gateway {name} не запрограммирован",
    gwNotProgrammedShort: "{name} не запрограммирован",
    gwNotProgrammedTitle: "Контроллер отвергает этот Gateway",
    gwNotProgrammedBody: "{said}.",
    gwNotProgrammedUpstream:
      "Ничего за ним не обслуживается, пока не починен сам Gateway: проблема стоит выше всех привязанных к нему маршрутов.",
    gwListenerRefusedSaid: "Слушатель {name}: {said}.",
    gwListenerRefusedSay: "{label}: контроллер отказал самому слушателю",
    gwListenerRefusedTitle: "Контроллер отказал слушателю, а не маршруту",
    gwListenerRefusedBody:
      "{said}. Ни один слушатель, который называет маршрут, не работает, поэтому маршрут отклонён при любом namespace и виде. Чинить нужно Gateway.",
    gwNoAddressPublishedSay: "Gateway {name} не публикует адрес",
    gwNoAddressPublishedShort: "{name} не публикует адрес",
    gwNoAddressPublishedTitle: "Адреса не прочитать",
    gwNoAddressPublishedBody:
      "Контроллер сообщает, что Gateway запрограммирован, а поле status.addresses необязательное: реализации в приватной или оверлейной сети публиковать там нечего. Значит, приложение не может сказать, куда приходит трафик, а это не то же самое, что сказать, что он не приходит.",
    gwNoAddressSay: "У Gateway {name} ещё нет адреса",
    gwNoAddressShort: "у {name} ещё нет адреса",
    gwNoAddressTitle: "Некуда отправлять трафик",
    gwNoAddressBody:
      "Контроллер принял Gateway, но адрес так и не назначен. На облачных LoadBalancer это ещё идущий provisioning, упор в квоту или отказ реализации выделить адрес. Пока адреса нет, трафику некуда приходить.",
    gwProgrammedQuietSay:
      "Gateway {name}: контроллер не отчитался о Programmed",
    gwProgrammedPendingSay:
      "Gateway {name}: ждёт, пока контроллер его запрограммирует",
    gwProgrammedSay: "Gateway {name} запрограммирован",
    gwListenerNamed: "Слушатель :{name}",
    gwListenerAny: "Слушатель",
    gwListenerNotFound: "неизвестно: слушатель не найден",
    gwAllHosts: "все хосты",
    gwNoControllerShort: "ни один контроллер не ответил",
    gwNoRouteStatusSay: "Контроллер не вынес вердикт об этом маршруте",
    gwNoRouteStatusShort: "нет статуса маршрута",
    gwNoRouteStatusTitle: "Об этом маршруте ничего не записано",
    gwNoRouteStatusBody:
      "Класс этого Gateway заявлен контроллером, и сам Gateway он не отверг, значит, контроллер работает и просто не записал статус для этого маршрута. Некоторые реализации до сих пор не пишут его для alpha-видов маршрутов. Идёт ли по маршруту трафик, отсюда не прочитать, а это не то же самое, что сказать, что не идёт.",
    gwNoStatusPeek:
      "Ни один контроллер не записал статус, так что этот маршрут ничего не обслуживает.",
    gwAcceptedPending: "Контроллер взял этого родителя и ещё не решил",
    gwNoAcceptedYet: "Контроллер написал статус, но вердикта Accepted ещё нет",
    gwListenerMatches: "{label} подходит этому маршруту",
    gwNsNotAllowedSay: "Слушатель не допускает маршруты из {namespace}",
    gwNsNotAllowedShort: "пространство имён {namespace} не допущено",
    gwNsNotAllowedTitle: "Пространство имён вне того, что допускает слушатель",
    gwNsNotAllowedBody:
      "{said}. allowedRoutes слушателя решают, каким пространствам имён можно привязываться. Расширьте их на Gateway или перенесите маршрут.",
    gwListenerRefusesSay: "{label} не принимает этот маршрут",
    gwHostnamesShort: "хосты не пересекаются",
    gwHostnamesTitle: "Хосты не пересекаются",
    gwRefusedWord: "отказано",
    gwRouteRefusedTitle: "Шлюз не принимает этот маршрут",
    gwRouteRefusedBody:
      "{said}. Непринятый маршрут никогда не программируется: YAML корректен, но никто его не обслуживает.",
    gwListenerAccepts: "{label} принимает этот маршрут",
    gwStaleTitle: "Этот вердикт относится к предыдущей версии маршрута",
    gwStaleBody:
      "Контроллер в последний раз смотрел на generation {observed}; вы на {current}. Всё ниже может измениться, когда он догонит, обычно за секунды. Здесь пока ничего не сломано, просто данные устарели.",
    gwNsAllowedListSay:
      "Пространство имён {namespace} допущено слушателем ({list})",
    gwNsAllowedSay: "Пространство имён {namespace} допущено слушателем",
    gwNsAllowedQuiet: "Пространство имён допущено слушателем",
    gwRefNotPermittedSay: "Ссылка на {target} не разрешена",
    gwRefNotPermittedAnon: "Одна из ссылок не разрешена",
    gwRefNotPermittedShort: "нужен ReferenceGrant в {namespace}",
    gwRefNotPermittedTitle:
      "Ни один ReferenceGrant в {namespace} её не разрешает",
    gwRefNotPermittedBody:
      "{said}. Ссылке через границу пространств имён нужно согласие целевого пространства имён, и пока его нет, контроллер обязан отклонять этот трафик. Исправит это ровно такой ReferenceGrant:",
    gwRefUnresolvedSay: "Одна из ссылок этого маршрута не разрешилась",
    gwRefUnresolvedShort: "ссылка не разрешилась",
    gwRefsResolveQuiet: "Контроллер не сообщил, разрешаются ли ссылки",
    gwRefsResolve: "Ссылки разрешаются",
    gwRefsPending: "Контроллер ещё не решил, разрешаются ли ссылки",
    gwRedirectsOnly:
      "Этот маршрут перенаправляет: бэкендов нет, и они не нужны",
    gwFilterNamed:
      "Назван фильтр-расширение, а бэкенд не назван; что делает фильтр, приложение не читает",
    gwNoBackendRefsSay: "Нет backendRefs: совпавшему запросу некуда идти",
    gwNoBackendRefsShort: "нет backendRefs: совпавшим запросам некуда идти",
    gwNoBackendRefsTitle: "Маршрут ловит трафик и роняет его",
    gwNoBackendRefsBody:
      "Во всех правилах нет backendRefs (и нет ни редиректа, ни фильтра-расширения). Совпавший запрос сразу получает ошибку от шлюза.",
    gwBackendsReading: "Бэкенд-Service: ещё читаются",
    gwEndpointsReading: "Эндпоинты: ещё читаются",
    gwBackendsUnread: "Бэкенд-Service: прочитать не удалось",
    gwEndpointsUnread: "Эндпоинты: прочитать не удалось",
    gwBackendMissingSay: "Бэкенд-Service {name} не существует в {namespace}",
    gwBackendMissingShort: "Service {name} не существует",
    gwWrongPortSay: "Service {name} не обслуживает порт {port}",
    gwWrongPortTitle: "Service существует, а порт нет",
    gwWrongPortBody:
      "Порт backendRef обязан быть одним из портов самого Service: трафик на любой другой номер отклоняется, не дойдя до пода.",
    gwNoPortsAtAll: "портов нет вовсе",
    gwBackendServes: "Бэкенд-Service {name} обслуживает",
    gwBackendExists: "Бэкенд-Service {name} существует",
    gwEndpointsQuiet: "Эндпоинты опубликованы и готовы",
    gwExternalName:
      "Разрешается в другое место (ExternalName), поэтому эндпоинтов нет по замыслу",
    gwReachableNothing: "Достижим снаружи: проверять нечего",
    gwReachableProbing: "Достижим снаружи: проверяем с этой машины",
    gwReachableAnswered: "Достижим снаружи: ответил на запрос с этой машины",
    gwReachableSilent: "Достижим снаружи: с этой машины никто не ответил",
    gwReachableUnchecked: "Достижим снаружи: DNS · TCP · ещё не проверено",
    gwNotReached: "не дошло",
    gwAboutGeneration: "о generation {observed}; вы на {current}",
    gwTlsToBackend: "TLS к этому бэкенду:",
    gwTrustsBundle: "доверяет набору {ca}",
    gwCaFrom: "CA из {refs}",
    gwPolicyUnknown: "неизвестно",
    gwPolicyTruncated: "принята; список предков может быть усечён",
    gwPolicyAccepted: "принята",
    gwProbeDisclaimer:
      "проверено с вашего ноутбука, не изнутри кластера; VPN или split DNS могут дать другой ответ",
    gwNothingToConnect: "не к чему подключаться",
    gwNoHostnameDialDirect:
      "на маршруте нет хоста, поэтому DNS проверять нечего; адрес шлюза набирается напрямую",
    gwDnsIdle: "DNS, ещё не проверено",
    gwResolving: "разрешается…",
    gwNoResolveFromHere: "отсюда не разрешается",
    gwResolvesTo: "разрешается в",
    gwNotTheGateways:
      "не адрес шлюза {address}. DNS всё ещё указывает в другое место; трафик в этот кластер так и не приходит.",
    gwGatewaysAddress: "адрес шлюза",
    gwUdpNoCheck:
      "TCP-коннект ничего не доказывает про UDP-слушатель, поэтому эта машина не делает вид, что проверила",
    gwNotCheckedYet: "ещё не проверено",
    gwWaitingDns: "ждёт DNS",
    gwConnecting: "подключается…",
    gwAnswersIn: "отвечает за {ms} мс",
    gwServing: "Обслуживает",
    gwGroupUnknown: "Не удалось определить, обслуживает ли",
    gwNotServing: "Не обслуживает",
    gwAllHostsListenerServes: "все хосты, которые обслуживает слушатель",
    gwStopsAtStep: "останавливается на шаге {n} из {total}",
    gwNoParentRefsPage:
      "Нет parentRefs: маршрут ни к чему не привязан и не обслуживает трафик.",
    gwRowClassMissing:
      "называет класс {name}, которого не существует, поэтому всё привязанное к нему не работает",
    gwRowClassUnclaimed:
      "класс {name} никто не заявил, поэтому всё привязанное к нему не работает",
    gwRowNotProgrammed: "не запрограммирован своим контроллером",
    gwRowNotProgrammedBecause:
      "не запрограммирован своим контроллером: {reason}",
    gwRowNoAddress: "ещё без адреса, так что трафику некуда приходить",
    gwRowNoParents:
      "нет parentRefs: ни к чему не привязан и не обслуживает трафик",
    gwRowMesh: "привязан к {parent}, это GAMMA, и здесь он не оценивается",
    gwRowRedirects: "перенаправляет: бэкендов нет, они не нужны",
    gwRowFilterNamed: "фильтр-расширение, и ни одного бэкенда",
    gwBrokenRefs: "битые ссылки",
    gwGatewayMissingWord: "шлюза нет",
    gwDoorGatewayClass: "Gateway · класс {name}",
    gwSpeaksTlsSni: "шлюз говорит с этим бэкендом по TLS, SNI {sni}",
    kindDoesNotExist: "{kind} {name} не существует",
    metaMissing: "{meta}, которого не существует",
    noneCount: "нет",
    gwStopsAtPhrase: "останавливается на {at}: {short}",
    gwStaleChipRow: "вердикт о gen {observed}, вы на {current}",
    gwContestedBy: "хост также заявлен {by}; побеждает более старый маршрут",
    gwGhostTooltip:
      "{kind} {name} не существует в {namespace}: маршрут называет объект, которого нет, и принять его некому. Обычно это опечатка, либо объект удалили после того, как маршрут был написан.",
    gwNoCrdsPage:
      "Этот кластер не обслуживает виды маршрутов Gateway API. Установите CRD (достаточно канала standard), и эта страница заполнится сама.",
    gwAllServing: "все обслуживаются",
    gwPulseLine: "Gateway {name} {say}.",
    gwNothingToDraw:
      "Для этого фильтра рисовать нечего: ни один маршрут не подходит.",
    gwCouldNotReadRoutes: "Не удалось прочитать маршруты в этой области.",
    readingRoutes: "Читаем маршруты…",
    gwNoRoutesInScope: "В текущей области маршрутов нет.",
    nothingMatchesFilter: "Ничего не подходит под фильтр.",
    gwReadingVerdicts: "Читаем вердикты: шлюзы, классы и эндпоинты ещё в пути…",
    gwMeshGroup: "Mesh",
    resolvesElsewhere: "разрешается в другой адрес",
    gwProgrammedWord: "запрограммирован",
    gwNotProgrammedWord: "не запрограммирован",
    gwNoAddressWord: "адреса пока нет",
    gwNoReadyPodBehind: "За {name} сейчас не стоит ни одного готового пода.",
    gwForwardThrough: "Пробросить этот порт через под, стоящий за {name}",
    gwNoListeners:
      "Слушателей нет: этот Gateway не принимает трафик, и ни один маршрут к нему не привяжется.",
    fromListenerSet: "из {name}",
    brokenWord: "сломан",
    sameDefault: "Same (по умолчанию)",
    noSuchGatewayClass: "такого GatewayClass нет",
    claimedBy: "заявлен {name}",
    refusedBy: "отвергнут {name}",
    noControllerClaimed: "ни один контроллер не заявил этот класс",
    meshGamma: "меш (GAMMA)",
    backendWeight: "вес {n}",
    storedVersion: "{version} (хранимая)",
    chainReadHereOnly:
      "Объекты {kind} прочитаны только в {namespace}, поэтому маршрут сюда из другого пространства имён здесь не нарисован.",
    chainNotRead:
      "Объекты {kind} не прочитаны, поэтому ведущий сюда маршрут здесь не нарисован.",
    couldNotAskRoutes:
      "Не удалось спросить интеграции, какие их маршруты ведут к этим Service, так что ниже может не хватать входа.",
    nonePublished: "не опубликованы",
    crdBundleUnread:
      "не прочитан: с этими правами список CRD не читается, поэтому неизвестно, не смешало ли их обновление",
    mixedCrdBundle:
      "версии смешаны: частичное обновление оставило CRD Gateway API из разных релизов",
    gwNoRouteKinds:
      "Кластер не обслуживает ни одного вида маршрутов, поэтому привязываться здесь нечему.",
    gwRoutesUnreadable:
      "Маршруты не удалось прочитать, поэтому неизвестно, привязано ли сюда что-то, а это не то же самое, что «ничего».",
    gwNoRouteNames:
      "Ни один маршрут не называет этот Gateway. Его слушатели отвечают, и каждый запрос получает то, что контроллер отдаёт для несовпавшего хоста.",
    gwAcceptedWord: "принят",
    couldNotReadGateways: "Не удалось прочитать шлюзы.",
    readingGateways: "Читаем шлюзы…",
    gwClassUnused:
      "Ни один Gateway не называет этот класс, так что его удаление сегодня ничего не сломает.",
    noAddressShort: "адреса нет",
    gwClassNoAnswer:
      "ни один контроллер не ответил, поэтому всё, что идёт через этот класс, не работает",
    nsNoLabelsSelector:
      "Меток нет, поэтому ни один namespaceSelector нигде не совпадает с этим пространством имён.",
    matchesEverythingWord: "всё",
    matchesEverything: "ловит всё",
    gwNoRules: "Правил нет: ничего не совпадает.",
    gwUninterpretedFilters: "фильтры, которые это приложение не трактует:",
    gwRedirectsNoBackends: "Перенаправляет: бэкендов нет, и они не нужны.",
    gwFilterNoBackends:
      "У этого правила нет бэкенда. Отвечает ли фильтр выше сам, решает фильтр: приложение его не читает и поэтому не берётся судить.",
    needsReferenceGrant: "нужен ReferenceGrant",
    zeroWeight: "0: трафик не получает",
    resolvesElsewhereExternal: "разрешается в другой адрес (ExternalName)",
    gwMeshNotInterpreted:
      "{list}: mesh-маршрутизация (GAMMA), это приложение её не трактует.",
    gwServingUnknown: "Непонятно: что-то не удалось прочитать",
    gwServingUndecided: "Пока непонятно: контроллер ещё не решил",
    gwCheckingInstall: "Проверяем, установлен ли Gateway API…",
    gwCouldNotCheckInstall:
      "Не удалось проверить, установлен ли Gateway API, поэтому страница не может сказать, что здесь есть.",
    gwCouldNotReadVerdicts:
      "Не удалось прочитать Gateway, поэтому ни один вердикт ниже не вердикт.",
    gwCouldNotReadBacking:
      "Не удалось прочитать Services за этими маршрутами, поэтому ни один вердикт ниже не вердикт.",
    gwNoConditionsYet: "Ни один контроллер ещё не записал условия.",
    gwProbeRefused: "отказано: адрес отвечает, но этот порт никто не слушает",
    gwProbeTimedOut:
      "время ожидания 3 с истекло: пакеты остаются без ответа, мешает файрвол или адрес неверный",
  },
  statusWords: {
    suspended: "Приостановлен",
    waiting: "Ожидает",
    active: "Активен",
    lastRunNotStarted: "Последний запуск не начался",
    lastRunNotSucceeded: "Последний запуск не удался",
    idle: "Простаивает",
    stalled: "Застрял",
    degraded: "Деградировал",
    retrying: "Повторяет попытку",
    crashLooping: "В цикле падений",
    restarting: "Перезапускается",
    crashLoopingCounted: {
      one: "в цикле падений",
      few: "в цикле падений",
      many: "в цикле падений",
      other: "в цикле падений",
    },
    stalledCounted: {
      one: "застрял",
      few: "застряли",
      many: "застряли",
      other: "застряли",
    },
    degradedCounted: {
      one: "деградировал",
      few: "деградировали",
      many: "деградировали",
      other: "деградировали",
    },
    idleCounted: {
      one: "простаивает",
      few: "простаивают",
      many: "простаивают",
      other: "простаивают",
    },
    retryingCounted: {
      one: "повторяет попытку",
      few: "повторяют попытку",
      many: "повторяют попытку",
      other: "повторяют попытку",
    },
    suspendedCounted: {
      one: "приостановлен",
      few: "приостановлены",
      many: "приостановлены",
      other: "приостановлены",
    },
    startingCounted: {
      one: "запускается",
      few: "запускаются",
      many: "запускаются",
      other: "запускаются",
    },
    troubledCounted: {
      one: "с проблемой",
      few: "с проблемами",
      many: "с проблемами",
      other: "с проблемами",
    },
    waitingCounted: {
      one: "ожидает",
      few: "ожидают",
      many: "ожидают",
      other: "ожидают",
    },
    ready: "Готов",
    progressing: "Развёртывается",
    unavailable: "Недоступен",
    paused: "На паузе",
    readyCounted: {
      one: "готов",
      few: "готовы",
      many: "готовы",
      other: "готовы",
    },
    progressingCounted: {
      one: "развёртывается",
      few: "развёртываются",
      many: "развёртываются",
      other: "развёртываются",
    },
    unavailableCounted: {
      one: "недоступен",
      few: "недоступны",
      many: "недоступны",
      other: "недоступны",
    },
    pausedCounted: {
      one: "на паузе",
      few: "на паузе",
      many: "на паузе",
      other: "на паузе",
    },
  },
  cause: {
    exited: "{container} завершился ({how})",
    restartedUnreported:
      "{container} перезапускался, а kubelet не сообщил, чем закончился его последний запуск",
    ranFor: "проработав {ran}",
    meansOomLimit: "убит за превышение своего лимита памяти {limit}",
    meansOomNoLimit:
      "убит из-за памяти, своего лимита у него нет: памяти не хватило узлу",
    meansStartError:
      "среда выполнения не смогла запустить его команду, так что он не стартовал",
    meansClean:
      "он завершился успешно, а политика перезапуска запускает его снова",
    meansNotExecutable:
      "его команда есть, но её нельзя запустить (права или формат)",
    meansNotFound: "его команды нет в образе",
    meansKilled:
      "убит сигналом SIGKILL извне: liveness-пробой, ядром или узлом",
    meansTerminated: "остановлен сигналом SIGTERM, как при штатной остановке",
    meansSegfault: "упал с ошибкой сегментации",
    meansAborted: "прервал себя сам (SIGABRT)",
    meansSignal: "убит сигналом {signal}",
    notReady:
      "{containers} работает, но не Ready, поэтому его Service его не учитывают",
    notReadyFor:
      "{containers} работает, но не Ready уже {age}, поэтому его Service его не учитывают",
    readinessProbe: "Его readiness-проба:",
    noReadinessProbe:
      "Readiness-пробы у него нет, значит его держат собственные проверки kubelet или readiness gate.",
    pullNotFound:
      "{container} не может стартовать: образа {image} нет в реестре",
    pullDenied:
      "{container} не может стартовать: реестр отказался отдать {image}",
    pullRateLimited:
      "{container} не может стартовать: реестр ограничивает частоту скачиваний {image}",
    pullUnreachable:
      "{container} не может стартовать: узел не может достучаться до реестра {image}",
    pullBackingOff:
      "{container} не может стартовать: скачать {image} не удалось, и kubelet ждёт перед следующей попыткой",
    pullBackingOffNote:
      "Пока kubelet ждёт, он не повторяет ошибку; ошибка последней попытки есть в событиях пода.",
    pullOther: "{container} не может стартовать: не удалось скачать {image}",
    pullSecretsNamed: "Под указывает pull-секреты {secrets}.",
    pullSecretsNone:
      "Под не указывает ни одного pull-секрета, так что приватный реестр не получит учётных данных, если их нет у его ServiceAccount.",
    invalidImage:
      "{container} не может стартовать: {image} не является корректной ссылкой на образ",
    configError:
      "{container} не удаётся создать: чего-то, что его спецификация берёт из ConfigMap или Secret, нет",
    createError: "{container} не удаётся создать средой выполнения контейнеров",
    runError: "{container} создан, но среда выполнения не смогла его запустить",
    blockedOther: "{container} не может стартовать ({reason})",
    kubeletSaid: "Слова kubelet:",
    unplaced: "Ни один узел не принимает этот под",
    unplacedOf: {
      one: "Ни один из {n} узла не принимает этот под",
      few: "Ни один из {n} узлов не принимает этот под",
      many: "Ни один из {n} узлов не принимает этот под",
      other: "Ни один из {n} узла не принимает этот под",
    },
    unplacedFor: "Ждёт узел уже {age}.",
    unfitShort: {
      one: "на {n} узле не хватает свободного {resource}, который он запрашивает",
      few: "на {n} узлах не хватает свободного {resource}, который он запрашивает",
      many: "на {n} узлах не хватает свободного {resource}, который он запрашивает",
      other:
        "на {n} узлах не хватает свободного {resource}, который он запрашивает",
    },
    unfitTaint: {
      one: "у {n} узла есть taint, который он не терпит: {taint}",
      few: "у {n} узлов есть taint, который он не терпит: {taint}",
      many: "у {n} узлов есть taint, который он не терпит: {taint}",
      other: "у {n} узлов есть taint, который он не терпит: {taint}",
    },
    unfitTaintUnnamed: {
      one: "у {n} узла есть taint, который он не терпит",
      few: "у {n} узлов есть taint, который он не терпит",
      many: "у {n} узлов есть taint, который он не терпит",
      other: "у {n} узлов есть taint, который он не терпит",
    },
    unfitSelector: {
      one: "{n} узел не подходит под его nodeSelector или affinity",
      few: "{n} узла не подходят под его nodeSelector или affinity",
      many: "{n} узлов не подходят под его nodeSelector или affinity",
      other: "{n} узлов не подходят под его nodeSelector или affinity",
    },
    unfitPodAffinity: {
      one: "{n} узел нарушает его pod affinity или anti-affinity",
      few: "{n} узла нарушают его pod affinity или anti-affinity",
      many: "{n} узлов нарушают его pod affinity или anti-affinity",
      other: "{n} узлов нарушают его pod affinity или anti-affinity",
    },
    unfitCordoned: {
      one: "{n} узел закордонен",
      few: "{n} узла закордонены",
      many: "{n} узлов закордонены",
      other: "{n} узлов закордонены",
    },
    unfitTooManyPods: {
      one: "на {n} узле уже максимум подов",
      few: "на {n} узлах уже максимум подов",
      many: "на {n} узлах уже максимум подов",
      other: "на {n} узлах уже максимум подов",
    },
    unfitVolumeZone: {
      one: "{n} узел не видит том, к которому он привязан",
      few: "{n} узла не видят том, к которому он привязан",
      many: "{n} узлов не видят том, к которому он привязан",
      other: "{n} узлов не видят том, к которому он привязан",
    },
    unfitTopology: {
      one: "{n} узел нарушил бы его topology spread",
      few: "{n} узла нарушили бы его topology spread",
      many: "{n} узлов нарушили бы его topology spread",
      other: "{n} узлов нарушили бы его topology spread",
    },
    unfitTopologyUnlabelled: {
      one: "у {n} узла нет метки {key}, по которой его topology spread распределяет поды",
      few: "у {n} узлов нет метки {key}, по которой его topology spread распределяет поды",
      many: "у {n} узлов нет метки {key}, по которой его topology spread распределяет поды",
      other:
        "у {n} узлов нет метки {key}, по которой его topology spread распределяет поды",
    },
    unfitTopologyUnlabelledOneOf: {
      one: "у {n} узла нет одной из меток, по которым его topology spread распределяет поды ({keys})",
      few: "у {n} узлов нет одной из меток, по которым его topology spread распределяет поды ({keys})",
      many: "у {n} узлов нет одной из меток, по которым его topology spread распределяет поды ({keys})",
      other:
        "у {n} узлов нет одной из меток, по которым его topology spread распределяет поды ({keys})",
    },
    unfitTopologyUnlabelledUnnamed: {
      one: "у {n} узла нет метки, по которой его topology spread распределяет поды",
      few: "у {n} узлов нет метки, по которой его topology spread распределяет поды",
      many: "у {n} узлов нет метки, по которой его topology spread распределяет поды",
      other:
        "у {n} узлов нет метки, по которой его topology spread распределяет поды",
    },
    unfitClaimsUnbound:
      "его PersistentVolumeClaim ещё не привязаны, поэтому планировщик узлы даже не рассматривал",
    unfitOther: {
      one: "{n} узел: {text}",
      few: "{n} узла: {text}",
      many: "{n} узлов: {text}",
      other: "{n} узлов: {text}",
    },
    schedulerSaid: "Слова планировщика:",
    exitMessage: "Его сообщение при выходе:",
    lastLine: "Его последняя строка:",
    loggedLine: "В его логе перед выходом:",
    logRefused: "Его лог недоступен с этими правами.",
    logFailed: "Не удалось прочитать его лог: {said}",
    creating: "Размещён на узле, а kubelet не запустил его контейнеры",
    creatingFor:
      "Размещён на узле {age} назад, а kubelet не запустил его контейнеры",
    creatingMissing: {
      one: "{objects} не существует, поэтому kubelet не может смонтировать том",
      few: "{objects} не существуют, поэтому kubelet не может смонтировать тома",
      many: "{objects} не существуют, поэтому kubelet не может смонтировать тома",
      other:
        "{objects} не существуют, поэтому kubelet не может смонтировать тома",
    },
    creatingVolume: "kubelet не может смонтировать его том {volume}",
    creatingVolumes: "kubelet не может смонтировать его тома",
    creatingSandbox:
      "kubelet не может создать его песочницу, которую настраивает сетевой плагин",
    creatingOther: "kubelet не запустил его контейнеры ({reason})",
    creatingAsk:
      "Чего он ждёт, сказано в предупреждениях kubelet в его событиях.",
    creatingReading: "Читаю предупреждения kubelet о нём…",
    creatingRefused:
      "Его события недоступны с этими правами, поэтому неизвестно, чего он ждёт.",
    creatingFailed: "Не удалось прочитать его события: {said}",
    creatingQuiet:
      "kubelet не хранит предупреждений о нём. Вероятно, дело в томе, который он монтирует, или в сетевом плагине: его песочница не поднята.",
    creatingQuietUnknown:
      "kubelet не хранит предупреждений о нём. Вероятно, дело в томе, который он монтирует, в сетевом плагине или в долгой загрузке образа.",
    claimClassMissing:
      "StorageClass {name} не существует, так что том для него никто не создаст",
    claimNoDefaultClass:
      "Он не указывает StorageClass, а класса по умолчанию в кластере нет, так что том для него никто не создаст",
    claimClassUnread:
      "Его StorageClass прочитать не удалось, поэтому неизвестно, ждёт ли он под по замыслу",
    claimNamesVolume:
      "Он запрашивает PersistentVolume {volume}, который к нему не привязался",
    claimVolumeMissing:
      "Он запрашивает PersistentVolume {volume}, которого не существует, так что останется Pending, пока том с таким именем не создадут",
    claimVolumeTaken:
      "Он запрашивает PersistentVolume {volume}, который привязан к PersistentVolumeClaim {claim}, так что к этому он не привяжется",
    claimVolumeReleased:
      "Он запрашивает PersistentVolume {volume} в состоянии Released: тот всё ещё держит удалённый PersistentVolumeClaim {claim} и не привяжется ни к кому другому, пока не очищен его claimRef",
    claimVolumeUnread:
      "Он запрашивает PersistentVolume {volume}, который прочитать не удалось, поэтому неизвестно, почему он не привязался",
    claimWaitsForPod:
      "StorageClass {name} привязывает том только после того, как запланирован под, который его монтирует",
    claimNoProvisioner:
      "StorageClass {name} ничего не создаёт, так что он ждёт PersistentVolume, созданный вручную",
    claimUnprovisioned:
      "{provisioner}, провизионер StorageClass {name}, ещё не создал для него том",
    claimBlocksPods:
      "Под, который его монтирует, не запустится, пока не привязан том.",
    claimStaticOnly:
      "Он явно не просит StorageClass, так что том для него никто не создаст; он ждёт PersistentVolume без класса",
    claimWarned: "Последнее предупреждение, {reason}:",
    podsRefused: "API-сервер отказывается создавать его поды",
    podsRefusedSaid: "API-сервер отказывается создавать его поды: {said}",
    refusalSaid: "Ответ API-сервера:",
    refusalRaw: "Что ответил API-сервер",
    refusedBySecurityLabel: {
      one: "Неймспейс {namespace} требует уровень Pod Security {level} своей меткой {label}, а этот шаблон не проходит {n} его проверку:",
      few: "Неймспейс {namespace} требует уровень Pod Security {level} своей меткой {label}, а этот шаблон не проходит {n} его проверки:",
      many: "Неймспейс {namespace} требует уровень Pod Security {level} своей меткой {label}, а этот шаблон не проходит {n} его проверок:",
      other:
        "Неймспейс {namespace} требует уровень Pod Security {level} своей меткой {label}, а этот шаблон не проходит {n} его проверки:",
    },
    refusedBySecurityDefault: {
      one: "Неймспейс {namespace} не задаёт свой уровень Pod Security, поэтому действует уровень кластера по умолчанию {level}, а этот шаблон не проходит {n} его проверку:",
      few: "Неймспейс {namespace} не задаёт свой уровень Pod Security, поэтому действует уровень кластера по умолчанию {level}, а этот шаблон не проходит {n} его проверки:",
      many: "Неймспейс {namespace} не задаёт свой уровень Pod Security, поэтому действует уровень кластера по умолчанию {level}, а этот шаблон не проходит {n} его проверок:",
      other:
        "Неймспейс {namespace} не задаёт свой уровень Pod Security, поэтому действует уровень кластера по умолчанию {level}, а этот шаблон не проходит {n} его проверки:",
    },
    refusedBySecurity: {
      one: "Pod Security требует от неймспейса {namespace} уровень {level}, а этот шаблон не проходит {n} его проверку:",
      few: "Pod Security требует от неймспейса {namespace} уровень {level}, а этот шаблон не проходит {n} его проверки:",
      many: "Pod Security требует от неймспейса {namespace} уровень {level}, а этот шаблон не проходит {n} его проверок:",
      other:
        "Pod Security требует от неймспейса {namespace} уровень {level}, а этот шаблон не проходит {n} его проверки:",
    },
    refusedSecurityWayOut:
      "Задайте это в шаблоне пода или попросите понизить уровень Pod Security неймспейса.",
    refusedByQuota:
      "В ResourceQuota {quota} не осталось места в этом неймспейсе для ещё одного пода:",
    refusedQuotaRow:
      "занято {used} из {limited}, ещё одному поду нужно {requested}",
    refusedQuotaAsks: "ещё одному поду нужно {requested}",
    refusedQuotaWayOut:
      "Освободите место: удалите или уменьшите что-то в неймспейсе, снизьте запросы каждого пода или поднимите квоту.",
    refusedByQuotaUnset:
      "ResourceQuota {quota} ограничивает эти ресурсы в неймспейсе, поэтому каждый контейнер обязан их задать, а этот шаблон их не задаёт:",
    refusedUnsetIn: "не задано в {containers}",
    refusedUnset: "не задано",
    refusedQuotaUnsetWayOut:
      "Задайте их в resources шаблона пода или добавьте LimitRange, который даст каждому контейнеру значения по умолчанию.",
    refusedByLimitRange:
      "LimitRange в этом неймспейсе ограничивает, сколько может просить каждый контейнер или под, и этот шаблон за границами:",
    refusedRangeMaximum: "не больше {allowed} на {per}, шаблон просит {asked}",
    refusedRangeMinimum: "не меньше {allowed} на {per}, шаблон просит {asked}",
    refusedRangeMaximumUnset:
      "не больше {allowed} на {per}, а шаблон не задаёт limit",
    refusedRangeMinimumUnset:
      "не меньше {allowed} на {per}, а шаблон не задаёт request",
    refusedRangeWayOut:
      "Измените resources в шаблоне пода или попросите изменить LimitRange.",
    refusedByServiceAccount:
      "Его поды запускаются от ServiceAccount {name}, а такого нет в неймспейсе {namespace}.",
    refusedServiceAccountWayOut:
      "Создайте его или укажите в serviceAccountName шаблона существующий.",
    refusedByPolicy:
      "ValidatingAdmissionPolicy {policy} не пускает эти поды через свою привязку {binding}. Она говорит:",
    refusedByWebhook:
      "Admission-вебхук {webhook} не пускает эти поды. Он говорит:",
    refusedByWebhookSilent:
      "Admission-вебхук {webhook} не пускает эти поды и не объясняет почему.",
    refusedRuleWayOut:
      "Измените шаблон пода, чтобы он прошёл, или обратитесь к владельцу правила.",
    refusedByWebhookDown:
      "Каждый новый под здесь должен одобрить admission-вебхук {webhook}, а API-сервер не может до него достучаться и поэтому отказывает. Ответ:",
    refusedWebhookService:
      "Вебхук обслуживает Service {service} в неймспейсе {namespace}.",
    refusedWebhookDownWayOut:
      "Поднимите бэкенд вебхука или попросите изменить его конфигурацию, чтобы он не проверял эти поды.",
    refusedByTerminating:
      "Неймспейс {namespace} удаляется, поэтому в нём нельзя создать ничего нового.",
    refusedShortSecurity: {
      one: "Pod Security {level} отклоняет его поды: не пройдена {n} проверка",
      few: "Pod Security {level} отклоняет его поды: не пройдены {n} проверки",
      many: "Pod Security {level} отклоняет его поды: не пройдено {n} проверок",
      other:
        "Pod Security {level} отклоняет его поды: не пройдены {n} проверки",
    },
    refusedShortQuota:
      "ResourceQuota {quota} отклоняет его поды: нет места для {resources}",
    refusedShortQuotaUnset:
      "ResourceQuota {quota} отклоняет его поды: не заданы {resources}",
    refusedShortRange: "LimitRange отклоняет его поды: {resources} вне границ",
    refusedShortServiceAccount:
      "Его поды отклонены: ServiceAccount {name} не существует",
    refusedShortPolicy:
      "ValidatingAdmissionPolicy {policy} отклоняет его поды: {said}",
    refusedShortWebhook:
      "Admission-вебхук {webhook} отклоняет его поды: {said}",
    refusedShortWebhookSilent: "Admission-вебхук {webhook} отклоняет его поды",
    refusedShortWebhookDown:
      "Его поды отклонены: admission-вебхук {webhook} недоступен",
    refusedShortTerminating:
      "Его поды отклонены: неймспейс {namespace} удаляется",
  },
  statusMeaning: {
    replaced:
      "Уже заменён: контроллер запустил вместо него другой под, а кластер хранит этот как запись.",
    phasePending:
      "кластер принял под, но ещё не все контейнеры запущены; обычно он ждёт узел или образ.",
    phaseRunning:
      "под размещён на узле, все контейнеры созданы, и хотя бы один из них работает или перезапускается.",
    phaseSucceeded:
      "все контейнеры завершились с кодом 0 и не будут перезапущены.",
    phaseFailed:
      "все контейнеры остановились, и хотя бы один из них завершился с ошибкой.",
    phaseUnknown:
      "узел перестал сообщать кластеру об этом поде, поэтому его состояние неизвестно.",
    containerCreating: "узел скачивает образы и готовит контейнеры.",
    podInitializing:
      "init-контейнеры завершились, запускаются контейнеры приложения.",
    crashLoopBackOff:
      "контейнер раз за разом завершается вскоре после запуска, и kubelet ждёт всё дольше перед каждым перезапуском; причину обычно видно в логах предыдущего запуска.",
    imagePullBackOff:
      "узел не смог скачать образ и ждёт перед новой попыткой; проверьте имя образа, его тег и секрет для доступа к реестру.",
    errImagePull:
      "последняя попытка скачать образ не удалась; проверьте имя образа, его тег и секрет для доступа к реестру.",
    createContainerConfigError:
      "нет ConfigMap, Secret или ключа, которые нужны контейнеру, поэтому его нельзя создать.",
    createContainerError:
      "среда выполнения отказалась создавать контейнер; причина указана в событиях пода.",
    invalidImageName: "ссылка на образ не является допустимым именем образа.",
    runContainerError:
      "контейнер создан, но не запустился; часто из-за неверной команды или отсутствующего файла.",
    startError:
      "среда выполнения не смогла запустить команду контейнера, поэтому он не работал ни разу; в цикле падений это слово видно между перезапусками.",
    oomKilled:
      "контейнер превысил лимит памяти и был принудительно остановлен.",
    error: "контейнер завершился с ненулевым кодом.",
    completed: "все контейнеры успешно завершились.",
    terminating:
      "под удалён и завершает работу; он исчезнет, когда его контейнеры остановятся и kubelet сообщит об этом. До тех пор его логи можно прочитать.",
    evicted: "узел вытеснил этот под, обычно из-за нехватки памяти или диска.",
    rejectedOnArrival:
      "kubelet не принял этот под, когда тот прибыл на узел, поэтому под ни разу не запускался. Ответ kubelet: {said}",
    nodeLost: "узел, на котором работает этот под, перестал отвечать.",
    schedulingGated:
      "под не назначается на узел, пока с него не снимут scheduling gates.",
    notReady:
      "контейнеры работают, но под не проходит проверку готовности, поэтому Service не отправляют ему трафик.",
    betweenCrashes:
      "Запущен между падениями: контейнер раз за разом завершается, и kubelet снова его запускает.",
    exitUnreported:
      "Перезапускался, а о последнем завершении kubelet не сообщает, поэтому неизвестно, падает ли контейнер до сих пор.",
    pendingTooLong:
      "Ожидает дольше, чем поду отведено до того, как это считается проблемой: минута на то, чтобы узел его принял, и десять минут на запуск после этого.",
    pendingStarting:
      "Запускается: ещё не истекло время, после которого под считается проблемой по одному лишь возрасту.",
    containerStatusUnknown:
      "состояние контейнера потеряно, обычно после перезапуска узла.",
    deadlineExceeded:
      "под работал дольше, чем разрешает activeDeadlineSeconds, и был остановлен.",
    kubectlPrints:
      "kubectl get pods выводит {status}: это слово его контейнеров, а значок показывает слово самого пода.",
    initProgress:
      "init-контейнеры запускаются по одному перед контейнерами приложения; завершено {done} из {total}.",
    initNote:
      "Это init-контейнер, он должен завершиться до запуска контейнеров приложения.",
    exitCode: "контейнер завершился с кодом {code} и не указал причину.",
    signal: "контейнер остановлен сигналом {signal}.",
    workloadReady: "все нужные реплики запущены и доступны.",
    workloadProgressing:
      "поднимаются новые поды или уходят старые: идёт развёртывание или масштабирование.",
    workloadIdle:
      "нагрузка намеренно масштабирована до нуля реплик, ничего не запущено.",
    workloadStalled:
      "развёртывание не продвинулось за отведённое время; старые поды могут продолжать обслуживать трафик.",
    workloadUnavailable: "готовых реплик меньше, чем нужно для работы.",
    workloadPaused:
      "развёртывание приостановлено: изменения шаблона не применяются, пока его не возобновят.",
    workloadWaiting: "контроллер ещё не обработал последнее изменение.",
    workloadDegraded:
      "развёртывание завершилось, но доступных реплик меньше, чем нужно.",
    jobComplete:
      "контроллер отметил Job как Complete: все нужные запуски прошли успешно.",
    jobFailed:
      "контроллер прекратил попытки и отметил Job как Failed по указанной причине.",
    jobSuspended:
      "Job приостановлен: новые поды не запускаются, пока его не возобновят.",
    jobRetrying:
      "под завершился с ошибкой, и Job пробует снова в пределах backoffLimit.",
    jobRunning: "поды работают, и ни один не завершился с ошибкой.",
    jobPending: "ни один под ещё не запущен.",
    jobFailedCreate:
      "API-сервер отказывается создавать его поды, поэтому он не запустился и сам не запустится.",
  },
  kindAbout: {
    Pod: "Pod запускает одну копию приложения: один или несколько контейнеров с общим сетевым адресом; здесь видно, какие копии работают, перезапускаются или зависли.",
    Deployment:
      "Deployment держит заданное число одинаковых подов и постепенно заменяет их при выходе новой версии; здесь видно, закончилось ли развёртывание.",
    ReplicaSet:
      "ReplicaSet держит фиксированное число одинаковых подов, а Deployment создаёт новый ReplicaSet для каждой новой версии, поэтому каждый ReplicaSet соответствует одной ревизии.",
    StatefulSet:
      "StatefulSet запускает поды, которые сохраняют имя и диск между перезапусками, как нужно базам данных и очередям; здесь видно, все ли реплики готовы.",
    DaemonSet:
      "DaemonSet запускает по одной копии пода на каждом узле или на каждом подходящем узле; так обычно работают агенты логов, метрик и сети.",
    Job: "Job запускает поды, пока задача не будет выполнена, и затем останавливается; здесь видно, завершилась ли разовая задача успешно, упала или ещё выполняется.",
    CronJob:
      "CronJob запускает Job по расписанию, как cron; здесь видно, когда был последний запуск и прошёл ли он успешно.",
    ConfigMap:
      "ConfigMap хранит настройки в виде ключей и значений, которые поды читают как переменные окружения или файлы, и его изменение не перезапускает поды, которые его используют.",
    Secret:
      "Secret хранит пароли, токены и ключи, которые поды читают как переменные окружения или файлы; значения закодированы в base64, а это не шифрование.",
    Service:
      "Service даёт группе подов одно постоянное имя и адрес внутри кластера, чтобы другие приложения находили их, пока сами поды появляются и исчезают.",
    Ingress:
      "Ingress направляет HTTP- и HTTPS-трафик извне кластера в Service по имени хоста и пути и ничего не делает, пока не установлен ingress-контроллер.",
    NetworkPolicy:
      "NetworkPolicy определяет, с какими подами можно обмениваться трафиком, и как только политика выбирает под, всё, что она не разрешает, отбрасывается.",
    Gateway:
      "Gateway служит точкой входа: принимает трафик на выбранных портах и именах хостов, а обслуживает его контроллер, установленный в кластере.",
    GatewayClass:
      "GatewayClass называет контроллер, который умеет запускать Gateway, примерно так же, как StorageClass называет вид диска.",
    HTTPRoute:
      "HTTPRoute направляет HTTP-запросы, пришедшие на Gateway, в Service по имени хоста, пути и заголовкам.",
    GRPCRoute:
      "GRPCRoute направляет gRPC-вызовы, пришедшие на Gateway, в Service по имени сервиса и метода.",
    TLSRoute:
      "TLSRoute направляет зашифрованные соединения, пришедшие на Gateway, в Service по имени хоста, которое запросил клиент, не расшифровывая их.",
    TCPRoute:
      "TCPRoute направляет TCP-соединения, пришедшие на порт Gateway, в Service.",
    UDPRoute:
      "UDPRoute направляет UDP-трафик, пришедший на порт Gateway, в Service.",
    PersistentVolumeClaim:
      "PersistentVolumeClaim запрашивает для пода диск заданного размера и остаётся в Pending, пока к нему не привязан PersistentVolume.",
    PersistentVolume:
      "PersistentVolume описывает часть хранилища в кластере, созданную администратором или по требованию через StorageClass; к нему может привязаться один PersistentVolumeClaim.",
    StorageClass:
      "StorageClass описывает вид хранилища, который кластер умеет создавать по требованию, например быстрый SSD или сетевой диск.",
    Endpoints:
      "Endpoints перечисляют адреса подов за каждым Service, то есть то, куда на самом деле уходит его трафик; если список пуст, Service никуда не ведёт.",
    Node: "Node соответствует одной машине, физической или виртуальной, на которой работают поды; здесь видно, готов ли каждый узел и насколько он загружен.",
    Event:
      "Кластер записывает Event, когда с объектом что-то происходит, например, планировщик назначил под на узел или проверка не прошла; такие записи исчезают примерно через час.",
    Namespace:
      "Namespace объединяет объекты внутри одного кластера в именованную группу, чтобы разделять команды и приложения; большинство имён должны быть уникальны только внутри одного пространства имён.",
    HorizontalPodAutoscaler:
      "HorizontalPodAutoscaler меняет число реплик нагрузки по CPU, памяти или другим метрикам.",
    PodDisruptionBudget:
      "PodDisruptionBudget ограничивает, сколько подов приложения можно остановить одновременно во время плановых работ, например при освобождении узла.",
    CustomResourceDefinition:
      "CustomResourceDefinition добавляет в API кластера новый вид объектов; так операторы и дополнения приносят свои ресурсы.",
    ServiceAccount:
      "ServiceAccount задаёт учётную запись, от имени которой процессы пода обращаются к API-серверу; что им разрешено, решают привязанные к ней роли.",
    Role: "Role перечисляет, что можно делать с какими ресурсами в одном пространстве имён, и ничего не разрешает, пока RoleBinding не выдаст её кому-то.",
    RoleBinding:
      "RoleBinding выдаёт правила Role или ClusterRole пользователям, группам или ServiceAccount в одном пространстве имён.",
    ClusterRole:
      "ClusterRole перечисляет, что можно делать с какими ресурсами во всём кластере или в пространстве имён, которое укажет RoleBinding.",
    ClusterRoleBinding:
      "ClusterRoleBinding выдаёт правила ClusterRole пользователям, группам или ServiceAccount сразу во всех пространствах имён.",
  },
  shortcuts: {
    title: "Клавиатура",
    lede: "Все клавиши, на которые отвечает приложение. Клавиши без модификаторов молчат в поле ввода и в терминале.",
    then: "затем",
    sectionGlobal: "Везде",
    filterClusters: "Найти кластер по имени",
    downloadFile: "Скачать открытый файл",
    upADirectory: "На каталог вверх",
    selectLogs: "Выделить строки на экране",
    connectCluster: "Подключиться к выбранному кластеру",
    scopeAnother: "Добавить в область ещё одно пространство имён",
    sectionNavigate: "Перейти",
    sectionPage: "На странице объекта",
    sectionTabs: "Вкладки",
    sectionTable: "В списке",
    sectionTree: "По владению",
    treeUp: "Перейти к тому, кто владеет объектом",
    treeDown: "Перейти к первому, чем он владеет",
    treeSiblings:
      "Перейти к предыдущему или следующему объекту того же вида у владельца",
    sectionLogs: "В просмотре логов",
    sectionMap: "На карте кластера",
    mapFind: "Найти на карте",
    mapOpen: "Открыть страницу объекта",
    mapPeek: "Открыть объект в боковой панели",
    palette: "Поиск и команды",
    settings: "Настройки",
    copyLink: "Скопировать ссылку на это место",
    help: "Этот список",
    escape: "Закрыть открытое",
    goOverview: "Обзор",
    goPods: "Pods",
    goDeployments: "Deployments",
    goServices: "Services",
    goIngresses: "Ingresses",
    goNodes: "Nodes",
    goEvents: "Events",
    goJobs: "Jobs",
    goConfigMaps: "ConfigMaps",
    tabOverview: "Вкладка «Обзор»",
    tabLogs: "Вкладка «Логи»",
    tabYaml: "Вкладка YAML",
    tabEvents: "Вкладка «События»",
    nextTab: "Следующая вкладка",
    previousTab: "Предыдущая вкладка",
    newTab: "Новая вкладка",
    closeTab: "Закрыть вкладку",
    goBack: "Назад, на страницу до этой во вкладке",
    nthTab: "Вкладка по номеру, 9 открывает последнюю",
    rowMove: "Переход между строками",
    rowOpen: "Открыть строку",
    rowControls: "Перейти по ссылкам и кнопкам строки",
    rowClear: "Снять выделение",
    rowFilter: "Перейти к фильтру списка",
    docs: "Документация Rubick",
    kindDocs: "{kind} в документации Kubernetes",
    soloContainer: "Только этот контейнер, по позиции в легенде",
    allContainers: "Все контейнеры",
  },
  paletteWords: {
    Pod: "под, поды, подов",
    Deployment: "деплоймент, деплойменты, развёртывание, развертывание",
    StatefulSet: "стейтфулсет, стейтфулсеты",
    DaemonSet: "демонсет, демонсеты",
    ReplicaSet: "репликасет, репликасеты",
    Job: "задание, задания, джоб, джобы",
    CronJob: "расписание, кронджоб, кронджобы",
    HorizontalPodAutoscaler: "автомасштабирование, автоскейлер",
    Service: "сервис, сервисы, служба, службы",
    Ingress: "ингресс, ингрессы",
    NetworkPolicy: "сетевая политика, сетевые политики",
    ConfigMap: "конфиг, конфиги, конфигмап, конфигмапы",
    Secret: "секрет, секреты",
    ServiceAccount: "сервисный аккаунт, сервисные аккаунты",
    Role: "роль, роли",
    RoleBinding: "привязка роли, привязки ролей",
    ClusterRole: "роль кластера, роли кластера",
    ClusterRoleBinding: "привязка роли кластера, привязки ролей кластера",
    PersistentVolumeClaim: "заявка на том, заявки на тома",
    PersistentVolume: "том, тома, диск, диски",
    StorageClass: "класс хранения, классы хранения",
    Namespace:
      "неймспейс, неймспейсы, пространство имён, пространства имён, пространство имен, пространства имен",
    Node: "узел, узлы, нода, ноды",
    overview: "обзор, главная",
    events: "событие, события",
    cost: "стоимость, цена, цены, расходы, траты, затраты, opencost, kubecost",
    helm: "хелм, релиз, релизы",
    apiResources: "ресурсы api, kind'ы",
    audit:
      "проверки, аудит, безопасность, лучшие практики, обновление, устаревшие api, удалённые api",
    myAccess: "мой доступ, мои права, права, что я могу, доступ",
    settings: "настройки, параметры",
    ports: "порты, проброс",
    terminals: "терминал, терминалы, консоль",
    changes: "таймлайн, история, хронология",
    topology: "карта, граф, схема, топология",
    traffic: "трафик, потоки, запросы, hubble, istio, beyla, caretta",
  },
  count: {
    failures: {
      one: "{n} сбой",
      few: "{n} сбоя",
      many: "{n} сбоев",
      other: "{n} сбоя",
    },
    failingNodes: {
      one: "{n} неисправен",
      few: "{n} неисправны",
      many: "{n} неисправны",
      other: "{n} неисправны",
    },
    warningNodes: {
      one: "{n} требует внимания",
      few: "{n} требуют внимания",
      many: "{n} требуют внимания",
      other: "{n} требуют внимания",
    },
    foundOnMap: {
      one: "На карте найден {n} объект",
      few: "На карте найдено {n} объекта",
      many: "На карте найдено {n} объектов",
      other: "На карте найдено {n} объекта",
    },
    policiesSelecting: {
      one: "{n} политика",
      few: "{n} политики",
      many: "{n} политик",
      other: "{n} политики",
    },
    events: {
      one: "{n} событие потока",
      few: "{n} события потоков",
      many: "{n} событий потоков",
      other: "{n} события потоков",
    },
    flows: {
      one: "{n} поток",
      few: "{n} потока",
      many: "{n} потоков",
      other: "{n} потока",
    },
    ofWorkloads: {
      one: "из {n} нагрузки",
      few: "из {n} нагрузок",
      many: "из {n} нагрузок",
      other: "из {n} нагрузки",
    },
    itsPods: {
      one: "её {n} пода",
      few: "её {n} подов",
      many: "её {n} подов",
      other: "её {n} пода",
    },
    mapObjects: {
      one: "{n} объект",
      few: "{n} объекта",
      many: "{n} объектов",
      other: "{n} объекта",
    },
    mapGroups: {
      one: "{n} группа",
      few: "{n} группы",
      many: "{n} групп",
      other: "{n} группы",
    },
    namespacesDrawn: {
      one: "Читаю кластер… нарисовано {n} пространство имён",
      few: "Читаю кластер… нарисовано {n} пространства имён",
      many: "Читаю кластер… нарисовано {n} пространств имён",
      other: "Читаю кластер… нарисовано {n} пространства имён",
    },
    secondsShort: "{n} с",
    pods: {
      one: "{n} под",
      few: "{n} пода",
      many: "{n} подов",
      other: "{n} пода",
    },
    dependents: {
      one: "владеет {n}",
      few: "владеет {n}",
      many: "владеет {n}",
      other: "владеет {n}",
    },
    servedKinds: {
      one: "{n} вид",
      few: "{n} вида",
      many: "{n} видов",
      other: "{n} вида",
    },
    kindsReadOf: {
      one: "Читаем виды ресурсов, за которыми можно следить: прочитан {n} из {total}",
      few: "Читаем виды ресурсов, за которыми можно следить: прочитано {n} из {total}",
      many: "Читаем виды ресурсов, за которыми можно следить: прочитано {n} из {total}",
      other:
        "Читаем виды ресурсов, за которыми можно следить: прочитано {n} из {total}",
    },
    servicesShut: {
      one: "{n} объект Service в {namespace}: {said}",
      few: "{n} объекта Service в {namespace}: {said}",
      many: "{n} объектов Service в {namespace}: {said}",
      other: "{n} объекта Service в {namespace}: {said}",
    },
    ingressesUnserved: {
      one: "{n} Ingress здесь запрашивает IngressClass, которого в кластере нет: {classes}",
      few: "{n} Ingress здесь запрашивают IngressClass, которого в кластере нет: {classes}",
      many: "{n} Ingress здесь запрашивают IngressClass, которого в кластере нет: {classes}",
      other:
        "{n} Ingress здесь запрашивают IngressClass, которого в кластере нет: {classes}",
    },
    kindsReadSettled: {
      one: "Прочитан {n} из {total} видов ресурсов, за которыми можно следить",
      few: "Прочитано {n} из {total} видов ресурсов, за которыми можно следить",
      many: "Прочитано {n} из {total} видов ресурсов, за которыми можно следить",
      other:
        "Прочитано {n} из {total} видов ресурсов, за которыми можно следить",
    },
    kindsListed: {
      one: "{n} из них читается списком по очереди, без слежения: на {at}",
      few: "{n} из них читаются списком по очереди, без слежения: самый старый список на {at}",
      many: "{n} из них читаются списком по очереди, без слежения: самый старый список на {at}",
      other:
        "{n} из них читаются списком по очереди, без слежения: самый старый список на {at}",
    },
    kindsServedLeftOut: {
      one: "на сервере {n} вид; Events и виды, за которыми нельзя следить, не читаются",
      few: "на сервере {n} вида; Events и виды, за которыми нельзя следить, не читаются",
      many: "на сервере {n} видов; Events и виды, за которыми нельзя следить, не читаются",
      other:
        "на сервере {n} вида; Events и виды, за которыми нельзя следить, не читаются",
    },
    readSoFar: {
      one: "Пока прочитан {n}",
      few: "Пока прочитано {n}",
      many: "Пока прочитано {n}",
      other: "Пока прочитано {n}",
    },
    kindsNotRead: {
      one: "{n} вид прочитан не полностью",
      few: "{n} вида прочитаны не полностью",
      many: "{n} видов прочитано не полностью",
      other: "{n} вида прочитано не полностью",
    },
    notReadList: "Не прочитано: {list}",
    podsStreaming: {
      one: "{streaming} из {n} пода стримится",
      few: "{streaming} из {n} подов стримится",
      many: "{streaming} из {n} подов стримится",
      other: "{streaming} из {n} пода стримится",
    },
    podsPaused: {
      one: "{n} под, на паузе",
      few: "{n} пода, на паузе",
      many: "{n} подов, на паузе",
      other: "{n} пода, на паузе",
    },
    podsUnreadable: {
      one: "{n} под не прочитан",
      few: "{n} пода не прочитаны",
      many: "{n} подов не прочитано",
      other: "{n} пода не прочитано",
    },
    podsFinished: {
      one: "{n} завершился, прочитан до конца",
      few: "{n} завершились, прочитаны до конца",
      many: "{n} завершились, прочитаны до конца",
      other: "{n} завершились, прочитаны до конца",
    },
    podsRestarting: {
      one: "{n} перезапускается, новый запуск не отслеживается",
      few: "{n} перезапускаются, новый запуск не отслеживается",
      many: "{n} перезапускаются, новый запуск не отслеживается",
      other: "{n} перезапускается, новый запуск не отслеживается",
    },
    podsNotFollowed: {
      one: "{n} не отслеживается",
      few: "{n} не отслеживаются",
      many: "{n} не отслеживаются",
      other: "{n} не отслеживается",
    },
    podsNotStarted: {
      one: "{n} не стартовал",
      few: "{n} не стартовали",
      many: "{n} не стартовали",
      other: "{n} не стартовал",
    },
    podsNoEarlierRun: {
      one: "{n} без прошлого запуска",
      few: "{n} без прошлого запуска",
      many: "{n} без прошлого запуска",
      other: "{n} без прошлого запуска",
    },
    podsGoneKept: {
      one: "{n} ушёл, строки сохранены",
      few: "{n} ушли, строки сохранены",
      many: "{n} ушли, строки сохранены",
      other: "{n} ушли, строки сохранены",
    },
    eventsWaiting: {
      one: "Показать {n} обновление",
      few: "Показать {n} обновления",
      many: "Показать {n} обновлений",
      other: "Показать {n} обновления",
    },
    eventObjects: {
      one: "{n} событие",
      few: "{n} события",
      many: "{n} событий",
      other: "{n} события",
    },
    eventSeries: {
      one: "{n} событие",
      few: "{n} события",
      many: "{n} событий",
      other: "{n} события",
    },
    keptClusters: {
      one: "{n} кластер",
      few: "{n} кластера",
      many: "{n} кластеров",
      other: "{n} кластера",
    },
    eventObjectsLatest: {
      one: "последнее {n} событие, остальные не прочитаны",
      few: "последние {n} события, остальные не прочитаны",
      many: "последние {n} событий, остальные не прочитаны",
      other: "последние {n} события, остальные не прочитаны",
    },
    storiesInWindow: {
      one: "{n} история с событиями за последние {span}",
      few: "{n} истории с событиями за последние {span}",
      many: "{n} историй с событиями за последние {span}",
      other: "{n} истории с событиями за последние {span}",
    },
    eventsSeen: {
      one: "произошло {n} раз",
      few: "произошло {n} раза",
      many: "произошло {n} раз",
      other: "произошло {n} раза",
    },
    namespacesHidden: {
      one: "{n} пространство имён скрыто: списки в нём недоступны",
      few: "{n} пространства имён скрыты: списки в них недоступны",
      many: "{n} пространств имён скрыто: списки в них недоступны",
      other: "{n} пространства имён скрыто: списки в них недоступны",
    },
    endpointsAcrossSlices: "{endpoints} в {slices}",
    endpointsCount: {
      one: "{n} эндпоинт",
      few: "{n} эндпоинта",
      other: "{n} эндпоинтов",
    },
    slicesCount: {
      one: "{n} срезе",
      few: "{n} срезах",
      other: "{n} срезах",
    },
    addressesCount: {
      one: "{n} адрес",
      few: "{n} адреса",
      other: "{n} адресов",
    },
    podsSelectorMatches: {
      one: "{n} под, подходящий под селектор",
      few: "{n} пода, подходящих под селектор",
      other: "{n} подов, подходящих под селектор",
    },
    addressesInEndpoints: {
      one: "{n} адрес в объекте Endpoints",
      few: "{n} адреса в объекте Endpoints",
      other: "{n} адресов в объекте Endpoints",
    },
    unroutedMatched: {
      one: "У {n} адреса, выбранного селектором, нет порта",
      few: "У {n} адресов, выбранных селектором, нет порта",
      many: "У {n} адресов, выбранных селектором, нет порта",
      other: "У {n} адреса, выбранного селектором, нет порта",
    },
    portsMatchNothing: {
      one: "{ports} не совпадает ни с одним портом, объявленным контейнерами этого пода",
      few: "{ports} не совпадают ни с одним портом, объявленным контейнерами этого пода",
      other:
        "{ports} не совпадают ни с одним портом, объявленным контейнерами этого пода",
    },
    slicesRead: {
      one: "Число взято из {n} EndpointSlice: именно его читает kube-proxy.",
      few: "Число взято из {n} EndpointSlice: именно их читает kube-proxy.",
      many: "Число взято из {n} EndpointSlice: именно их читает kube-proxy.",
      other: "Число взято из {n} EndpointSlice: именно их читает kube-proxy.",
    },
    addressesAgree: {
      one: "Здесь {n} адрес, как и в EndpointSlice.",
      few: "Здесь {n} адреса, как и в EndpointSlice.",
      many: "Здесь {n} адресов, как и в EndpointSlice.",
      other: "Здесь {n} адреса, как и в EndpointSlice.",
    },
    disruptionsAllowed: {
      one: "разрешено {n} прерывание",
      few: "разрешено {n} прерывания",
      other: "разрешено {n} прерываний",
    },
    attemptsCount: {
      one: "{n} попытка",
      few: "{n} попытки",
      other: "{n} попыток",
    },
    ngxWorkers: {
      one: "{n} воркер nginx, какой бы ни была квота контейнера по CPU.",
      few: "{n} воркера nginx, какой бы ни была квота контейнера по CPU.",
      other: "{n} воркеров nginx, какой бы ни была квота контейнера по CPU.",
    },
    nginxSeconds: {
      one: "{n} секунда",
      few: "{n} секунды",
      other: "{n} секунд",
    },
    nginxRatePerSecond: {
      one: "Одному адресу клиента разрешён {n} запрос в секунду; остальные отклоняются с кодом 503.",
      few: "Одному адресу клиента разрешено {n} запроса в секунду; остальные отклоняются с кодом 503.",
      other:
        "Одному адресу клиента разрешено {n} запросов в секунду; остальные отклоняются с кодом 503.",
    },
    nginxRatePerMinute: {
      one: "Одному адресу клиента разрешён {n} запрос в минуту; остальные отклоняются с кодом 503.",
      few: "Одному адресу клиента разрешено {n} запроса в минуту; остальные отклоняются с кодом 503.",
      other:
        "Одному адресу клиента разрешено {n} запросов в минуту; остальные отклоняются с кодом 503.",
    },
    nginxConnections: {
      one: "Один адрес клиента может держать {n} соединение одновременно.",
      few: "Один адрес клиента может держать {n} соединения одновременно.",
      other: "Один адрес клиента может держать {n} соединений одновременно.",
    },
    readyOfTotal: "готово {ready} из {total}",
    takeTrafficOfTotal: {
      one: "трафик принимает {n} из {total}",
      few: "трафик принимают {n} из {total}",
      many: "трафик принимают {n} из {total}",
      other: "трафик принимают {n} из {total}",
    },
    addressesOffPort: {
      one: "{n} адрес лежит в EndpointSlice без портов: у него нет ни одного порта, на который указывает этот Service, поэтому трафик туда не идёт",
      few: "{n} адреса лежат в EndpointSlice без портов: у них нет ни одного порта, на который указывает этот Service, поэтому трафик туда не идёт",
      many: "{n} адресов лежат в EndpointSlice без портов: у них нет ни одного порта, на который указывает этот Service, поэтому трафик туда не идёт",
      other:
        "{n} адреса лежат в EndpointSlice без портов: у них нет ни одного порта, на который указывает этот Service, поэтому трафик туда не идёт",
    },
    addressesReadyOffPort: {
      one: "{n} готовый адрес лежит в EndpointSlice без портов: у него нет ни одного порта, на который указывает этот Service, поэтому трафик туда не идёт",
      few: "{n} готовых адреса лежат в EndpointSlice без портов: у них нет ни одного порта, на который указывает этот Service, поэтому трафик туда не идёт",
      many: "{n} готовых адресов лежат в EndpointSlice без портов: у них нет ни одного порта, на который указывает этот Service, поэтому трафик туда не идёт",
      other:
        "{n} готовых адреса лежат в EndpointSlice без портов: у них нет ни одного порта, на который указывает этот Service, поэтому трафик туда не идёт",
    },
    addressesTakeNoTraffic: {
      one: "{n} из его адресов не принимает трафик",
      few: "{n} из его адресов не принимают трафик",
      many: "{n} из его адресов не принимают трафик",
      other: "{n} из его адресов не принимают трафик",
    },
    readyFraction: "готово {ready}/{total}",
    completedFraction: "завершено {done}/{total}",
    restartsWithLast: {
      one: "{n} перезапуск, последний {ago} назад",
      few: "{n} перезапуска, последний {ago} назад",
      other: "{n} перезапусков, последний {ago} назад",
    },
    restartsPlain: {
      one: "{n} перезапуск",
      few: "{n} перезапуска",
      other: "{n} перезапусков",
    },
    restartsBy: "{restarts}: {split}",
    restartsExitUnreported: {
      one: "{n} перезапуск, о последнем завершении не сообщено",
      few: "{n} перезапуска, о последнем завершении не сообщено",
      many: "{n} перезапусков, о последнем завершении не сообщено",
      other: "{n} перезапуска, о последнем завершении не сообщено",
    },
    policyShutsPods: {
      one: "NetworkPolicy {names} не пускает к этим подам ни одного подключения",
      few: "NetworkPolicy {names} не пускают к этим подам ни одного подключения",
      other:
        "NetworkPolicy {names} не пускают к этим подам ни одного подключения",
    },
    policyShutsPort: {
      one: "NetworkPolicy {names} ничего не пускает на {ports}",
      few: "NetworkPolicy {names} ничего не пускают на {ports}",
      other: "NetworkPolicy {names} ничего не пускают на {ports}",
    },
    policyRefusesClient: {
      one: "NetworkPolicy {names} не пускает к этим подам {client}",
      few: "NetworkPolicy {names} не пускают к этим подам {client}",
      other: "NetworkPolicy {names} не пускают к этим подам {client}",
    },
    policyRefusesClientOnPort: {
      one: "NetworkPolicy {names} не пускает {client} к этим подам на {ports}",
      few: "NetworkPolicy {names} не пускают {client} к этим подам на {ports}",
      other:
        "NetworkPolicy {names} не пускают {client} к этим подам на {ports}",
    },
    doorDecides: {
      one: "NetworkPolicy {names} решает, кто может подключиться к этим подам",
      few: "NetworkPolicy {names} решают, кто может подключиться к этим подам",
      other:
        "NetworkPolicy {names} решают, кто может подключиться к этим подам",
    },
    doorEgressDecides: {
      one: "NetworkPolicy {names} над подами {client} решает, может ли он подключиться к этим подам",
      few: "NetworkPolicy {names} над подами {client} решают, может ли он подключиться к этим подам",
      other:
        "NetworkPolicy {names} над подами {client} решают, может ли он подключиться к этим подам",
    },
    doorEgressDecidesFor: {
      one: "NetworkPolicy {names} над подами {client} решает, может ли он подключиться к подам за {service}",
      few: "NetworkPolicy {names} над подами {client} решают, может ли он подключиться к подам за {service}",
      other:
        "NetworkPolicy {names} над подами {client} решают, может ли он подключиться к подам за {service}",
    },
    policyHoldsBackClient: {
      one: "NetworkPolicy {names} не выпускает подключения {client} к подам этого Service",
      few: "NetworkPolicy {names} не выпускают подключения {client} к подам этого Service",
      other:
        "NetworkPolicy {names} не выпускают подключения {client} к подам этого Service",
    },
    doorDecidesFor: {
      one: "NetworkPolicy {names} решает, кто может подключиться к подам за {service}",
      few: "NetworkPolicy {names} решают, кто может подключиться к подам за {service}",
      other:
        "NetworkPolicy {names} решают, кто может подключиться к подам за {service}",
    },
    healthBackendEgressUnchecked: {
      one: "Service {name}: NetworkPolicy {names} над собственными подами {client} решает, куда он может подключаться, а может ли он подключиться к этим подам, не проверено: {why}",
      few: "Service {name}: NetworkPolicy {names} над собственными подами {client} решают, куда он может подключаться, а может ли он подключиться к этим подам, не проверено: {why}",
      other:
        "Service {name}: NetworkPolicy {names} над собственными подами {client} решают, куда он может подключаться, а может ли он подключиться к этим подам, не проверено: {why}",
    },
    healthBackendDoorUnchecked: {
      one: "Service {name}: NetworkPolicy {names} решает, кто может подключиться к его подам, а может ли {client}, не проверено: {why}",
      few: "Service {name}: NetworkPolicy {names} решают, кто может подключиться к его подам, а может ли {client}, не проверено: {why}",
      other:
        "Service {name}: NetworkPolicy {names} решают, кто может подключиться к его подам, а может ли {client}, не проверено: {why}",
    },
    podsMatchAllReady: {
      one: "{n} под подходит под его селектор, и он Ready",
      few: "{n} пода подходят под его селектор, и все они Ready",
      other: "{n} подов подходят под его селектор, и все они Ready",
    },
    podsMatchSomeReady: {
      one: "{n} под подходит под его селектор, из них Ready: {ready}",
      few: "{n} пода подходят под его селектор, из них Ready: {ready}",
      other: "{n} подов подходят под его селектор, из них Ready: {ready}",
    },
    endpointsNoneReady: {
      one: "Эндпоинты для {selector} называют {n} адрес, и он не готов",
      few: "Эндпоинты для {selector} называют {n} адреса, и ни один не готов",
      many: "Эндпоинты для {selector} называют {n} адресов, и ни один не готов",
      other: "Эндпоинты для {selector} называют {n} адреса, и ни один не готов",
    },
    podsCarryNotReady: {
      one: "У {n} пода метка {selector}, и он не готов",
      few: "У {n} подов метка {selector}, и ни один не готов",
      many: "У {n} подов метка {selector}, и ни один не готов",
      other: "У {n} пода метка {selector}, и ни один не готов",
    },
    podsCarryNoneOwn: {
      one: "У {n} пода метка {selector}, он не от этого {kind} и не готов",
      few: "У {n} подов метка {selector}, ни один не от этого {kind}, и ни один не готов",
      many: "У {n} подов метка {selector}, ни один не от этого {kind}, и ни один не готов",
      other:
        "У {n} пода метка {selector}, ни один не от этого {kind}, и ни один не готов",
    },
    podsCarrySomeOwn: {
      one: "У {n} пода метка {selector}, и он не готов",
      few: "У {n} подов метка {selector}, из них {own} от этого {kind}, и ни один не готов",
      many: "У {n} подов метка {selector}, из них {own} от этого {kind}, и ни один не готов",
      other:
        "У {n} пода метка {selector}, из них {own} от этого {kind}, и ни один не готов",
    },
    podsCarryPartOf: {
      one: "У {n} пода метка {carries}, но нет {lacks}",
      few: "У {n} подов метка {carries}, но нет {lacks}",
      many: "У {n} подов метка {carries}, но нет {lacks}",
      other: "У {n} пода метка {carries}, но нет {lacks}",
    },
    policyNearLabel: {
      one: "Ни у одного пода в {namespace} нет метки {asked}, а у {n} пода есть метка {carried}, которая отличается на один-два символа. Если имелась в виду она, исправьте селектор.",
      few: "Ни у одного пода в {namespace} нет метки {asked}, а у {n} подов есть метка {carried}, которая отличается на один-два символа. Если имелась в виду она, исправьте селектор.",
      many: "Ни у одного пода в {namespace} нет метки {asked}, а у {n} подов есть метка {carried}, которая отличается на один-два символа. Если имелась в виду она, исправьте селектор.",
      other:
        "Ни у одного пода в {namespace} нет метки {asked}, а у {n} пода есть метка {carried}, которая отличается на один-два символа. Если имелась в виду она, исправьте селектор.",
    },
    reconcilersFromSources: {
      one: "{n} реконсилятор из {sources}",
      few: "{n} реконсилятора из {sources}",
      many: "{n} реконсиляторов из {sources}",
      other: "{n} реконсиляторов из {sources}",
    },
    reconcilersSomeUnread: {
      one: "{n} реконсилятор · часть видов не прочитана",
      few: "{n} реконсилятора · часть видов не прочитана",
      many: "{n} реконсиляторов · часть видов не прочитана",
      other: "{n} реконсиляторов · часть видов не прочитана",
    },
    sources: {
      one: "{n} источник",
      few: "{n} источника",
      many: "{n} источников",
      other: "{n} источников",
    },
    notReconcilingAndFirst: {
      one: "{n} из {total} не согласуется, такие идут первыми",
      few: "{n} из {total} не согласуются, такие идут первыми",
      many: "{n} из {total} не согласуются, такие идут первыми",
      other: "{n} из {total} не согласуются, такие идут первыми",
    },
    reconcilersAllApplied: {
      one: "{n} реконсилятор, всё применено",
      few: "{n} реконсилятора, всё применено",
      many: "{n} реконсиляторов, всё применено",
      other: "{n} реконсиляторов, всё применено",
    },
    overPlainHttp: "{n} по обычному HTTP",
    ingressProxyHosts: {
      one: "Этот Service является собственным прокси {vendor}, а этот Ingress служит ему парадной дверью; {n} обслуживаемый им хост находится на",
      few: "Этот Service является собственным прокси {vendor}, а этот Ingress служит ему парадной дверью; {n} обслуживаемых им хоста находятся на",
      many: "Этот Service является собственным прокси {vendor}, а этот Ingress служит ему парадной дверью; {n} обслуживаемых им хостов находятся на",
      other:
        "Этот Service является собственным прокси {vendor}, а этот Ingress служит ему парадной дверью; {n} обслуживаемых им хостов находятся на",
    },
    moreCertificatesInBundle: {
      one: "и ещё {n} сертификат в связке",
      few: "и ещё {n} сертификата в связке",
      many: "и ещё {n} сертификатов в связке",
      other: "и ещё {n} сертификатов в связке",
    },
    kindInstances: "Экземпляры {kind}",
    otherRevisionsAtZero: {
      one: "ещё {n} ревизия масштабирована до нуля",
      few: "ещё {n} ревизии масштабированы до нуля",
      many: "ещё {n} ревизий масштабированы до нуля",
      other: "ещё {n} ревизии масштабированы до нуля",
    },
    needAttentionOfTotal: {
      one: "{n} из {total} требует внимания",
      few: "{n} из {total} требуют внимания",
      many: "{n} из {total} требуют внимания",
      other: "{n} из {total} требуют внимания",
    },
    issuersNotReady: {
      one: "{n} издатель не готов",
      few: "{n} издателя не готовы",
      many: "{n} издателей не готовы",
      other: "{n} издателя не готовы",
    },
    servedNotInDnsNames: {
      one: "{names} отдаётся из этого Secret и не указан в его {field}. Все остальные экраны считают это исправным, ведь Secret заполнен, сертификат действителен и Ingress отдаёт трафик, а браузер просто отказывается соединяться.",
      few: "{names} отдаются из этого Secret и не указаны в его {field}. Все остальные экраны считают это исправным, ведь Secret заполнен, сертификат действителен и Ingress отдаёт трафик, а браузер просто отказывается соединяться.",
      many: "{names} отдаются из этого Secret и не указаны в его {field}. Все остальные экраны считают это исправным, ведь Secret заполнен, сертификат действителен и Ingress отдаёт трафик, а браузер просто отказывается соединяться.",
      other:
        "{names} отдаются из этого Secret и не указаны в его {field}. Все остальные экраны считают это исправным, ведь Secret заполнен, сертификат действителен и Ingress отдаёт трафик, а браузер просто отказывается соединяться.",
    },
    servicesFrontThis: {
      one: "перед этим стоит {n} Service",
      few: "перед этим стоят {n} Service",
      many: "перед этим стоят {n} Service",
      other: "перед этим стоят {n} Service",
    },
    routesToUndefinedSubset: {
      one: "{n} маршрут в набор, который никто не определяет",
      few: "{n} маршрута в набор, который никто не определяет",
      many: "{n} маршрутов в набор, который никто не определяет",
      other: "{n} маршрута в набор, который никто не определяет",
    },
    rules: {
      one: "{n} правило",
      few: "{n} правила",
      many: "{n} правил",
      other: "{n} правила",
    },
    gatewaysNamed: {
      one: "назван {n} Gateway",
      few: "названо {n} Gateway",
      many: "названо {n} Gateway",
      other: "названо {n} Gateway",
    },
    hostsNameItNoneCovered: {
      one: "{n} хост называет его, ни один не покрыт",
      few: "{n} хоста называют его, ни один не покрыт",
      many: "{n} хостов называют его, ни один не покрыт",
      other: "{n} хоста называют его, ни один не покрыт",
    },
    subsetsNothingRoutesTo: {
      one: "{list}: в него ничего не маршрутизируется",
      few: "{list}: в них ничего не маршрутизируется",
      many: "{list}: в них ничего не маршрутизируется",
      other: "{list}: в них ничего не маршрутизируется",
    },
    runningSegment: {
      one: "выполняется",
      few: "выполняются",
      many: "выполняются",
      other: "выполняются",
    },
    succeededSegment: {
      one: "завершился",
      few: "завершились",
      many: "завершились",
      other: "завершились",
    },
    failedSegment: {
      one: "не удался",
      few: "не удались",
      many: "не удались",
      other: "не удались",
    },
    jobsSucceededSegment: {
      one: "завершилась",
      few: "завершились",
      many: "завершились",
      other: "завершились",
    },
    jobsFailedSegment: {
      one: "не удалась",
      few: "не удались",
      many: "не удались",
      other: "не удались",
    },
    retryingSegment: {
      one: "повторяется",
      few: "повторяются",
      many: "повторяются",
      other: "повторяются",
    },
    jobsNotStartedSegment: {
      one: "не запустилась",
      few: "не запустились",
      many: "не запустились",
      other: "не запустились",
    },
    jobsRefusedSegment: {
      one: "с отклонёнными подами",
      few: "с отклонёнными подами",
      many: "с отклонёнными подами",
      other: "с отклонёнными подами",
    },
    jobsSuspendedSegment: {
      one: "приостановлена",
      few: "приостановлены",
      many: "приостановлены",
      other: "приостановлены",
    },
    notScheduledSegment: {
      one: "не назначен",
      few: "не назначены",
      many: "не назначены",
      other: "не назначены",
    },
    plusMore: "ещё {n}",
    hostsNeedAttention: {
      one: "{n} {of} требует внимания",
      few: "{n} {of} требуют внимания",
      many: "{n} {of} требуют внимания",
      other: "{n} {of} требуют внимания",
    },
    ofHosts: {
      one: "из {n} хоста",
      few: "из {n} хостов",
      many: "из {n} хостов",
      other: "из {n} хостов",
    },
    ofApplications: {
      one: "из {n} приложения",
      few: "из {n} приложений",
      many: "из {n} приложений",
      other: "из {n} приложений",
    },
    binaryValues: {
      one: "{n} двоичное",
      few: "{n} двоичных",
      many: "{n} двоичных",
      other: "{n} двоичных",
    },
    snippetsOfRawNginx: {
      one: "{n} вставка сырой конфигурации nginx",
      few: "{n} вставки сырой конфигурации nginx",
      many: "{n} вставок сырой конфигурации nginx",
      other: "{n} вставки сырой конфигурации nginx",
    },
    middlewaresUnused: {
      one: "{n} middleware не используется",
      few: "{n} middleware не используются",
      many: "{n} middleware не используются",
      other: "{n} middleware не используются",
    },
    hostsBrokenOfTotal: {
      one: "{n} {of} сломан",
      few: "{n} {of} сломаны",
      many: "{n} {of} сломаны",
      other: "{n} {of} сломаны",
    },
    hostsLandHere: {
      one: "{n} хост приходит сюда",
      few: "{n} хоста приходят сюда",
      many: "{n} хостов приходят сюда",
      other: "{n} хоста приходят сюда",
    },
    inDays: {
      one: "через {n} день",
      few: "через {n} дня",
      many: "через {n} дней",
      other: "через {n} дня",
    },
    crdServices: {
      one: "{n} сервис",
      few: "{n} сервиса",
      many: "{n} сервисов",
      other: "{n} сервиса",
    },
    crdServers: {
      one: "{n} сервер",
      few: "{n} сервера",
      many: "{n} серверов",
      other: "{n} сервера",
    },
    cipherSuites: {
      one: "{n} набор шифров",
      few: "{n} набора шифров",
      many: "{n} наборов шифров",
      other: "{n} набора шифров",
    },
    dnsNames: {
      one: "{n} имя",
      few: "{n} имени",
      many: "{n} имён",
      other: "{n} имени",
    },
    daysAgo: {
      one: "{n} день назад",
      few: "{n} дня назад",
      many: "{n} дней назад",
      other: "{n} дня назад",
    },
    warningEvents: {
      one: "{n} предупреждение",
      few: "{n} предупреждения",
      many: "{n} предупреждений",
      other: "{n} предупреждения",
    },
    railRowsBelow: {
      one: "ещё {n} пункт ниже",
      few: "ещё {n} пункта ниже",
      many: "ещё {n} пунктов ниже",
      other: "ещё {n} пункта ниже",
    },
    normalEvents: {
      one: "{n} обычное событие",
      few: "{n} обычных события",
      many: "{n} обычных событий",
      other: "{n} обычного события",
    },
    hiddenByTypeFilter: {
      one: "ещё {n} событие скрыто фильтром по типу",
      few: "ещё {n} события скрыты фильтром по типу",
      many: "ещё {n} событий скрыто фильтром по типу",
      other: "ещё {n} события скрыто фильтром по типу",
    },
    typeFilterLeavesRest: "фильтр по типу не показывает остальные события",
    latestKept: "из последних {n}",
    inThoseStories: "в этих историях",
    podsRefusedOrSkipped: {
      one: "Для {n} пода выселение отклонено или пропущено.",
      few: "Для {n} подов выселение отклонено или пропущено.",
      many: "Для {n} подов выселение отклонено или пропущено.",
      other: "Для {n} пода выселение отклонено или пропущено.",
    },
    unansweredEvictions: {
      one: "Нет ответа на {n} запрос о выселении.",
      few: "Нет ответа на {n} запроса о выселении.",
      many: "Нет ответа на {n} запросов о выселении.",
      other: "Нет ответа на {n} запроса о выселении.",
    },
    waitingOnPods: {
      one: "Ждём {n} под.",
      few: "Ждём {n} пода.",
      many: "Ждём {n} подов.",
      other: "Ждём {n} пода.",
    },
    podsStillLeaving: {
      one: "{n} ещё уезжает.",
      few: "{n} ещё уезжают.",
      many: "{n} ещё уезжают.",
      other: "{n} ещё уезжают.",
    },
    daemonsetPodsStay: {
      one: "{n} под DaemonSet остаётся, как и всегда.",
      few: "{n} пода DaemonSet остаются, как и всегда.",
      many: "{n} подов DaemonSet остаются, как и всегда.",
      other: "{n} пода DaemonSet остаются, как и всегда.",
    },
    staticPodsStay: {
      one: "{n} статический под остаётся: он принадлежит узлу, а не кластеру.",
      few: "{n} статических пода остаются: они принадлежат узлу, а не кластеру.",
      many: "{n} статических подов остаются: они принадлежат узлу, а не кластеру.",
      other:
        "{n} статических пода остаются: они принадлежат узлу, а не кластеру.",
    },
    podsHadAlreadyLeft: {
      one: "{n} под ушёл сам ещё раньше.",
      few: "{n} пода ушли сами ещё раньше.",
      many: "{n} подов ушли сами ещё раньше.",
      other: "{n} пода ушли сами ещё раньше.",
    },
    podsMovedOff: {
      one: "Уехал {n} под.",
      few: "Уехало {n} пода.",
      many: "Уехало {n} подов.",
      other: "Уехало {n} пода.",
    },
    budgetsAllowNoEviction: {
      one: "{n} бюджет прерываний на этом узле не разрешает вытеснить ничего.",
      few: "{n} бюджета прерываний на этом узле не разрешают вытеснить ничего.",
      many: "{n} бюджетов прерываний на этом узле не разрешают вытеснить ничего.",
      other:
        "{n} бюджета прерываний на этом узле не разрешают вытеснить ничего.",
    },
    applicationsNeedAttention: {
      one: "{n} {of} требует внимания",
      few: "{n} {of} требуют внимания",
      many: "{n} {of} требуют внимания",
      other: "{n} {of} требуют внимания",
    },
    failingAndFirst: "со сбоем {n} из {total}, такие идут первыми",
    objects: {
      one: "{n} объект",
      few: "{n} объекта",
      many: "{n} объектов",
      other: "{n} объекта",
    },
    toLookAt: {
      one: "{n} требует внимания",
      few: "{n} требуют внимания",
      many: "{n} требуют внимания",
      other: "{n} требуют внимания",
    },
    andMoreSynced: {
      one: "и ещё {n}, который Argo считает синхронизированным",
      few: "и ещё {n}, которые Argo считает синхронизированными",
      many: "и ещё {n}, которые Argo считает синхронизированными",
      other: "и ещё {n}, которые Argo считает синхронизированными",
    },
    argoRetriesAfterAttempts: {
      one: "Argo повторяет попытки и получает ошибку, уже {n} попытка; ничего не сойдётся, пока не изменится манифест.",
      few: "Argo повторяет попытки и получает ошибку, уже {n} попытки; ничего не сойдётся, пока не изменится манифест.",
      many: "Argo повторяет попытки и получает ошибку, уже {n} попыток; ничего не сойдётся, пока не изменится манифест.",
      other:
        "Argo повторяет попытки и получает ошибку, уже {n} попытки; ничего не сойдётся, пока не изменится манифест.",
    },
    resourcesDegraded: {
      one: "{list} в состоянии Degraded",
      few: "{list} в состоянии Degraded",
      many: "{list} в состоянии Degraded",
      other: "{list} в состоянии Degraded",
    },
    syncedOutOfSync:
      "{synced} синхронизировано · {drifted} рассинхронизировано",
    jobsKept: {
      one: "задача в истории",
      few: "задачи в истории",
      many: "задач в истории",
      other: "задачи в истории",
    },
    nodesWanted: {
      one: "требуемый узел",
      few: "требуемых узла",
      many: "требуемых узлов",
      other: "требуемого узла",
    },
    volumes: {
      one: "{n} том",
      few: "{n} тома",
      many: "{n} томов",
      other: "{n} тома",
    },
    declaredWord: "заявлено",
    notBound: {
      one: "{n} не привязан",
      few: "{n} не привязаны",
      many: "{n} не привязано",
      other: "{n} не привязаны",
    },
    usedOfTotal: "занято {used} из {total}",
    params: {
      one: "{n} параметр",
      few: "{n} параметра",
      many: "{n} параметров",
      other: "{n} параметра",
    },
    chars: {
      one: "{n} символ",
      few: "{n} символа",
      many: "{n} символов",
      other: "{n} символа",
    },
    valuesCopiedWithBinary: {
      one: "Скопировано {n} значение, {binary} в виде base64.",
      few: "Скопировано {n} значения, {binary} в виде base64.",
      many: "Скопировано {n} значений, {binary} в виде base64.",
      other: "Скопировано {n} значения, {binary} в виде base64.",
    },
    allValuesCopied: {
      one: "Скопировано {n} значение.",
      few: "Скопированы все {n} значения.",
      many: "Скопированы все {n} значений.",
      other: "Скопированы все {n} значения.",
    },
    ofThem: "{n} из них",
    otherNodes: {
      one: "{n} чужой узел",
      few: "{n} чужих узла",
      many: "{n} чужих узлов",
      other: "{n} чужих узла",
    },
    nodesNotScraped: {
      one: "{n} узел этого кластера не опрашивается",
      few: "{n} узла этого кластера не опрашиваются",
      many: "{n} узлов этого кластера не опрашиваются",
      other: "{n} узла этого кластера не опрашиваются",
    },
    seriesRightNow: {
      one: "{n} ряд сейчас",
      few: "{n} ряда сейчас",
      many: "{n} рядов сейчас",
      other: "{n} ряда сейчас",
    },
    familiesAbsent: {
      one: "{n} из четырёх семейств отсутствует",
      few: "{n} из четырёх семейств отсутствуют",
      many: "{n} из четырёх семейств отсутствуют",
      other: "{n} из четырёх семейств отсутствуют",
    },
    lastMinutes: {
      one: "последняя {n} минута",
      few: "последние {n} минуты",
      many: "последние {n} минут",
      other: "последние {n} минуты",
    },
    namespacesNotAsked: {
      one: "Ещё {n} пространство имён не опрашивалось. Проверка стоит одного запроса на каждое, а страница, которой нужна сотня запросов, чтобы сказать «да», не стоила бы открытия.",
      few: "Ещё {n} пространства имён не опрашивались. Проверка стоит одного запроса на каждое, а страница, которой нужна сотня запросов, чтобы сказать «да», не стоила бы открытия.",
      many: "Ещё {n} пространств имён не опрашивались. Проверка стоит одного запроса на каждое, а страница, которой нужна сотня запросов, чтобы сказать «да», не стоила бы открытия.",
      other:
        "Ещё {n} пространства имён не опрашивались. Проверка стоит одного запроса на каждое, а страница, которой нужна сотня запросов, чтобы сказать «да», не стоила бы открытия.",
    },
    identities: {
      one: "{n} удостоверение",
      few: "{n} удостоверения",
      many: "{n} удостоверений",
      other: "{n} удостоверения",
    },
    bindingsNameMissingIdentity: {
      one: "{n} привязка ссылается на несуществующее удостоверение",
      few: "{n} привязки ссылаются на несуществующее удостоверение",
      many: "{n} привязок ссылаются на несуществующее удостоверение",
      other: "{n} привязки ссылаются на несуществующее удостоверение",
    },
    errorsInSlices: {
      one: "Ошибки в {n} срезе: {list}",
      few: "Ошибки в {n} срезах: {list}",
      many: "Ошибки в {n} срезах: {list}",
      other: "Ошибки в {n} срезах: {list}",
    },
    ofLimitKept: "из {limit} хранится",
    linesPerSecond: {
      one: "{rate} строка/с",
      few: "{rate} строки/с",
      many: "{rate} строк/с",
      other: "{rate} строки/с",
    },
    keptPerSecond: "{rate} остаётся/с",
    ofPerSecond: " из {rate}/с",
    arrivingBefore: "{rate}/с приходило до включения",
    shown: "{n} показано",
    hiddenByFilter: "{n} скрыто фильтром и группировкой",
    frozenLines: {
      one: "{count} замороженная строка",
      few: "{count} замороженные строки",
      many: "{count} замороженных строк",
      other: "{count} замороженных строк",
    },
    spanInSlices: "{span}, срезы по {step}",
    runOverSpan: "× {count} за {span}",
    runAtOnce: "× {count} в один и тот же момент",
    densitySummary: {
      one: "Плотность лога во времени: {n} срез по {step}, с {from} до {to}.",
      few: "Плотность лога во времени: {n} среза по {step}, с {from} до {to}.",
      many: "Плотность лога во времени: {n} срезов по {step}, с {from} до {to}.",
      other:
        "Плотность лога во времени: {n} среза по {step}, с {from} до {to}.",
    },
    densityTotals: "{lines}, {errors}, {warnings}.",
    densityLines: {
      one: "{count} строка",
      few: "{count} строки",
      many: "{count} строк",
      other: "{count} строки",
    },
    densityErrors: {
      one: "{count} ошибка",
      few: "{count} ошибки",
      many: "{count} ошибок",
      other: "{count} ошибки",
    },
    densityWarnings: {
      one: "{count} предупреждение",
      few: "{count} предупреждения",
      many: "{count} предупреждений",
      other: "{count} предупреждения",
    },
    busiestSlice: {
      one: "Самый плотный срез {clock}: {lines} строка.",
      few: "Самый плотный срез {clock}: {lines} строки.",
      many: "Самый плотный срез {clock}: {lines} строк.",
      other: "Самый плотный срез {clock}: {lines} строки.",
    },
    andNMore: ", и ещё {n}",
    acrossNamespaces: {
      one: "в {n} пространстве имён",
      few: "в {n} пространствах имён",
      many: "в {n} пространствах имён",
      other: "в {n} пространствах имён",
    },
    ingressObjects: {
      one: "{n} объект Ingress",
      few: "{n} объекта Ingress",
      many: "{n} объектов Ingress",
      other: "{n} объекта Ingress",
    },
    ofNodePodCapacity: {
      one: "из {n} возможного на этом узле",
      few: "из {n} возможных на этом узле",
      many: "из {n} возможных на этом узле",
      other: "из {n} возможных на этом узле",
    },
    andMore: "и ещё {n}",
    hiddenShowAll: "скрыто: {n} · показать все",
    legendLinesHeld: {
      one: "Здесь удерживается {count} строка из {name}",
      few: "Здесь удерживаются {count} строки из {name}",
      many: "Здесь удерживается {count} строк из {name}",
      other: "Здесь удерживаются {count} строки из {name}",
    },
    heldFor: "уже {age}",
    historyMoreNotHeld: {
      one: "Вернулась ещё {count} строка, но она не удержана: живой поток уже занял «Хранить {keep}». Увеличьте его или очистите панель и спросите снова.",
      few: "Вернулись ещё {count} строки, но они не удержаны: живой поток уже занял «Хранить {keep}». Увеличьте его или очистите панель и спросите снова.",
      many: "Вернулось ещё {count} строк, но они не удержаны: живой поток уже занял «Хранить {keep}». Увеличьте его или очистите панель и спросите снова.",
      other:
        "Вернулись ещё {count} строки, но они не удержаны: живой поток уже занял «Хранить {keep}». Увеличьте его или очистите панель и спросите снова.",
    },
    historyTruncated: {
      one: "Показана самая новая {count} строка этого диапазона. Достигнут предел, и внутри есть ещё.",
      few: "Показаны самые новые {count} строки этого диапазона. Достигнут предел, и внутри есть ещё.",
      many: "Показаны самые новые {count} строк этого диапазона. Достигнут предел, и внутри есть ещё.",
      other:
        "Показаны самые новые {count} строки этого диапазона. Достигнут предел, и внутри есть ещё.",
    },
    trafficReadings: {
      one: "Сеть: {n} измерение, сейчас вх. {rx}, исх. {tx}, пик {peak}",
      few: "Сеть: {n} измерения, сейчас вх. {rx}, исх. {tx}, пик {peak}",
      many: "Сеть: {n} измерений, сейчас вх. {rx}, исх. {tx}, пик {peak}",
      other: "Сеть: {n} измерения, сейчас вх. {rx}, исх. {tx}, пик {peak}",
    },
    certificatesAcrossNamespaces: {
      one: "{n} сертификат во всех пространствах имён",
      few: "{n} сертификата во всех пространствах имён",
      many: "{n} сертификатов во всех пространствах имён",
      other: "{n} сертификата во всех пространствах имён",
    },
    certificatesNoneWithProblem: {
      one: "{n} сертификат, без проблем",
      few: "{n} сертификата, ни одного с проблемой",
      many: "{n} сертификатов, ни одного с проблемой",
      other: "{n} сертификата, ни одного с проблемой",
    },
    shownOfTotal: "{n} из {total}",
    brokenAndFirst: "сломано {n} из {total}, такие идут первыми",
    servedOnNames: {
      one: "Отдаётся на {n} имени, которого нет в сертификате",
      few: "Отдаётся на {n} именах, которых нет в сертификате",
      many: "Отдаётся на {n} именах, которых нет в сертификате",
      other: "Отдаётся на {n} именах, которых нет в сертификате",
    },
    failedAttemptsSoFar: {
      one: "уже {n} неудачная попытка",
      few: "уже {n} неудачные попытки",
      many: "уже {n} неудачных попыток",
      other: "уже {n} неудачные попытки",
    },
    nothingSignsCanRenew: {
      one: "Пока он в таком состоянии, ничто подписанное им не обновится, а его называет {n} сертификат.",
      few: "Пока он в таком состоянии, ничто подписанное им не обновится, а его называют {n} сертификата.",
      many: "Пока он в таком состоянии, ничто подписанное им не обновится, а его называют {n} сертификатов.",
      other:
        "Пока он в таком состоянии, ничто подписанное им не обновится, а его называют {n} сертификата.",
    },
    healthyAndSigns: {
      one: "Он в порядке и подписывает {n} сертификат.",
      few: "Он в порядке и подписывает {n} сертификата.",
      many: "Он в порядке и подписывает {n} сертификатов.",
      other: "Он в порядке и подписывает {n} сертификата.",
    },
    vendorProxyHosts: {
      one: "собственный прокси {vendor}: обслуживаемый им хост ({n}) описан на",
      few: "собственный прокси {vendor}: обслуживаемые им хосты ({n}) описаны на",
      many: "собственный прокси {vendor}: обслуживаемые им хосты ({n}) описаны на",
      other:
        "собственный прокси {vendor}: обслуживаемые им хосты ({n}) описаны на",
    },
    nOfTotal: "{n} из {total}",
    gwControllerConfiguredBody: {
      one: "{keys} говорит контроллеру этого маршрута, что отвечать. По спеке правило без backendRefs получило бы 500; здесь оно получит то, что сказано там, а это приложение не читает.",
      few: "{keys} говорят контроллеру этого маршрута, что отвечать. По спеке правило без backendRefs получило бы 500; здесь оно получит то, что сказано там, а это приложение не читает.",
      many: "{keys} говорят контроллеру этого маршрута, что отвечать. По спеке правило без backendRefs получило бы 500; здесь оно получит то, что сказано там, а это приложение не читает.",
      other:
        "{keys} говорят контроллеру этого маршрута, что отвечать. По спеке правило без backendRefs получило бы 500; здесь оно получит то, что сказано там, а это приложение не читает.",
    },
    keysReferenced: {
      one: "Ссылка на {n} ключ",
      few: "Ссылки на {n} ключа",
      many: "Ссылки на {n} ключей",
      other: "Ссылки на {n} ключа",
    },
    keysReferencedAbsent: "отсутствуют: {absent}",
    podsFailing: {
      one: "{n} из {total} упал · {name}: {status}",
      few: "{n} из {total} упали · {name}: {status}",
      many: "{n} из {total} упало · {name}: {status}",
      other: "{n} из {total} упало · {name}: {status}",
    },
    someSpot: "{n} из {total} прерываемых",
    machineTypes: {
      one: "{n} тип машин",
      few: "{n} типа машин",
      many: "{n} типов машин",
      other: "{n} типов машин",
    },
    zonesCount: {
      one: "{n} зона",
      few: "{n} зоны",
      many: "{n} зон",
      other: "{n} зон",
    },
    nodesCount: {
      one: "{n} узел",
      few: "{n} узла",
      many: "{n} узлов",
      other: "{n} узлов",
    },
    allSpot: "прерываемые",
    nByHand: {
      one: "{n} адрес вручную",
      few: "{n} адреса вручную",
      many: "{n} адресов вручную",
      other: "{n} адреса вручную",
    },
    nReady: {
      one: "{n} адрес готов",
      few: "{n} адреса готовы",
      many: "{n} адресов готово",
      other: "{n} адреса готово",
    },
    nNotReady: {
      one: "{n} адрес не готов",
      few: "{n} адреса не готовы",
      many: "{n} адресов не готово",
      other: "{n} адреса не готово",
    },
    nPublished: {
      one: "{n} адрес опубликован",
      few: "{n} адреса опубликованы",
      many: "{n} адресов опубликовано",
      other: "{n} адреса опубликовано",
    },
    nDraining: {
      one: "{n} завершается",
      few: "{n} завершаются",
      many: "{n} завершаются",
      other: "{n} завершаются",
    },
    ofN: "из {n}",
    nDecoded: "разобрано {n}",
    nNotRead: "не разобрано {n}",
    worthALook: "на {n} стоит взглянуть",
    worthALookOfTotal: "на {n} из {total} стоит взглянуть",
    notCheckedOfTotal: "{n} из {total} без проверки",
    hostsAcrossNamespaces: {
      one: "{n} хост во всех пространствах имён",
      few: "{n} хоста во всех пространствах имён",
      many: "{n} хостов во всех пространствах имён",
      other: "{n} хоста во всех пространствах имён",
    },
    traefikLegacyUnconfirmed: {
      one: "{n} IngressRoute здесь хранится в группе traefik.containo.us. Traefik 2.10 и 2.11 читают эту группу, а v3 нет; версию этого прокси прочитать не удалось, поэтому он показан как обслуживаемый.",
      few: "{n} IngressRoute здесь хранятся в группе traefik.containo.us. Traefik 2.10 и 2.11 читают эту группу, а v3 нет; версию этого прокси прочитать не удалось, поэтому они показаны как обслуживаемые.",
      many: "{n} IngressRoute здесь хранятся в группе traefik.containo.us. Traefik 2.10 и 2.11 читают эту группу, а v3 нет; версию этого прокси прочитать не удалось, поэтому они показаны как обслуживаемые.",
      other:
        "{n} IngressRoute здесь хранятся в группе traefik.containo.us. Traefik 2.10 и 2.11 читают эту группу, а v3 нет; версию этого прокси прочитать не удалось, поэтому они показаны как обслуживаемые.",
    },
    hostsNoneWithProblem: {
      one: "{n} хост, проблем нет",
      few: "{n} хоста, проблем нет",
      many: "{n} хостов, проблем нет",
      other: "{n} хоста, проблем нет",
    },
    linesShownAsWritten: {
      one: "{n} строка здесь показана как написана.",
      few: "{n} строки здесь показаны как написаны.",
      many: "{n} строк здесь показаны как написаны.",
      other: "{n} строки здесь показаны как написаны.",
    },
    failedPodsFolded: {
      one: "{n} упавший под",
      few: "{n} упавших пода",
      many: "{n} упавших подов",
      other: "{n} упавших пода",
    },
    replacedPodsFolded: {
      one: "{n} под уже заменён новым, последний",
      few: "{n} пода уже заменены новыми, последний",
      many: "{n} подов уже заменены новыми, последний",
      other: "{n} пода уже заменены новыми, последний",
    },
    restartNoun: {
      one: "перезапуск",
      few: "перезапуска",
      many: "перезапусков",
      other: "перезапуска",
    },
    podNoun: { one: "под", few: "пода", many: "подов", other: "пода" },
    replacedPods: {
      one: "{n} под, заменённый контроллером",
      few: "{n} пода, заменённых контроллером",
      many: "{n} подов, заменённых контроллером",
      other: "{n} пода, заменённых контроллером",
    },
    replacedPodsHint:
      "Эти поды упали, и контроллер запустил вместо них другие. Кластер хранит их как запись, пока их кто-нибудь не удалит.",
    failedInJobRows: {
      one: "{n} Failed, в строке своего Job",
      few: "{n} Failed, в строках своих Job",
      many: "{n} Failed, в строках своих Job",
      other: "{n} Failed, в строках своих Job",
    },
    replacedInRows: {
      one: "{n} Failed и заменён, в строке своей нагрузки",
      few: "{n} Failed и заменены, в строках своих нагрузок",
      many: "{n} Failed и заменены, в строках своих нагрузок",
      other: "{n} Failed и заменены, в строках своих нагрузок",
    },
    worstFirst: "{n} · сначала худшие",
    worstFirstPartial: "{n} · сначала худшие · проверено не всё",
    moreMostSevere: "ещё {n}; показаны {shown} самых серьёзных",
    unrankedProblems: {
      one: "{n} проблема вне списка",
      few: "{n} проблемы вне списка",
      many: "{n} проблем вне списка",
      other: "{n} проблемы вне списка",
    },
    readySegment: {
      one: "готова",
      few: "готовы",
      many: "готовы",
      other: "готовы",
    },
    notReadySegment: {
      one: "не готова",
      few: "не готовы",
      many: "не готовы",
      other: "не готовы",
    },
    nodesReadySegment: {
      one: "готов",
      few: "готовы",
      many: "готовы",
      other: "готовы",
    },
    nodesNotReadySegment: {
      one: "не готов",
      few: "не готовы",
      many: "не готовы",
      other: "не готовы",
    },
    startingSegment: {
      one: "запускается",
      few: "запускаются",
      many: "запускаются",
      other: "запускаются",
    },
    failingSegment: {
      one: "сбоит",
      few: "сбоят",
      many: "сбоят",
      other: "сбоят",
    },
    notCreatedSegment: {
      one: "не создана",
      few: "не созданы",
      many: "не созданы",
      other: "не созданы",
    },
    podNotCreatedSegment: {
      one: "не создан",
      few: "не созданы",
      many: "не созданы",
      other: "не созданы",
    },
    fromEndpoint: "из {endpoint}",
    watchingFromNow: "наблюдаем с этого момента",
    watchedSincePageOpen: "наблюдаем с {time} · пока {span}",
    nodes: {
      one: "{n} узел",
      few: "{n} узла",
      many: "{n} узлов",
      other: "{n} узла",
    },
    clusters: {
      one: "{n} кластер",
      few: "{n} кластера",
      many: "{n} кластеров",
      other: "{n} кластера",
    },
    users: {
      one: "{n} пользователь",
      few: "{n} пользователя",
      many: "{n} пользователей",
      other: "{n} пользователя",
    },
    typeAtLeastChars: {
      one: "Введите хотя бы {n} символ, чтобы искать ресурсы.",
      few: "Введите хотя бы {n} символа, чтобы искать ресурсы.",
      many: "Введите хотя бы {n} символов, чтобы искать ресурсы.",
      other: "Введите хотя бы {n} символа, чтобы искать ресурсы.",
    },
    matchCount: {
      one: "{n} совпадение",
      few: "{n} совпадения",
      many: "{n} совпадений",
      other: "{n} совпадения",
    },
    matchesCapped: { other: "{n}+ совпадений · предел" },
    moreOnThisCluster: "ещё {n} на этом кластере",
    kindsSearchedByName: {
      one: "Поиск по имени в {n} виде ресурсов",
      few: "Поиск по имени в {n} видах ресурсов",
      many: "Поиск по имени в {n} видах ресурсов",
      other: "Поиск по имени в {n} вида ресурсов",
    },
    kindsSearchedOfServed: {
      one: "Поиск по имени в {searched} из {n} вида ресурсов на сервере",
      few: "Поиск по имени в {searched} из {n} видов ресурсов на сервере",
      many: "Поиск по имени в {searched} из {n} видов ресурсов на сервере",
      other: "Поиск по имени в {searched} из {n} вида ресурсов на сервере",
    },
    kindsTimedOut: {
      one: "Превышено время ожидания для {n} вида",
      few: "Превышено время ожидания для {n} видов",
      many: "Превышено время ожидания для {n} видов",
      other: "Превышено время ожидания для {n} вида",
    },
    kindsStillLoading: {
      one: "{n} вид ещё загружается",
      few: "{n} вида ещё загружаются",
      many: "{n} видов ещё загружается",
      other: "{n} вида ещё загружаются",
    },
    kindsPartlyRefused: {
      one: "{n} из них запрещён в части пространств имён",
      few: "{n} из них запрещены в части пространств имён",
      many: "{n} из них запрещены в части пространств имён",
      other: "{n} из них запрещены в части пространств имён",
    },
    kindsRefusedWherever: {
      one: "{n} вид запрещён везде, где спрашивали",
      few: "{n} вида запрещены везде, где спрашивали",
      many: "{n} видов запрещены везде, где спрашивали",
      other: "{n} вида запрещены везде, где спрашивали",
    },
    kindsPartlyUnread: {
      one: "{n} из них не удалось прочитать в части пространств имён",
      few: "{n} из них не удалось прочитать в части пространств имён",
      many: "{n} из них не удалось прочитать в части пространств имён",
      other: "{n} из них не удалось прочитать в части пространств имён",
    },
    kindsUnreadWherever: {
      one: "{n} вид не удалось прочитать нигде, где спрашивали",
      few: "{n} вида не удалось прочитать нигде, где спрашивали",
      many: "{n} видов не удалось прочитать нигде, где спрашивали",
      other: "{n} вида не удалось прочитать нигде, где спрашивали",
    },
    kindsRefusedSomewhere: {
      one: "{n} вид запрещён в части пространств имён",
      few: "{n} вида запрещены в части пространств имён",
      many: "{n} видов запрещены в части пространств имён",
      other: "{n} вида запрещены в части пространств имён",
    },
    kindsUnreadSomewhere: {
      one: "{n} вид не удалось прочитать в части пространств имён",
      few: "{n} вида не удалось прочитать в части пространств имён",
      many: "{n} видов не удалось прочитать в части пространств имён",
      other: "{n} вида не удалось прочитать в части пространств имён",
    },
    kindsNotSearched: {
      one: "в {n} виде не искали",
      few: "в {n} видах не искали",
      many: "в {n} видах не искали",
      other: "в {n} вида не искали",
    },
    kindsNotListable: {
      one: "{n} вид не отдаётся списком никому",
      few: "{n} вида не отдаются списком никому",
      many: "{n} видов не отдаются списком никому",
      other: "{n} вида не отдаются списком никому",
    },
    apiGroupsNotDiscovered: {
      one: "{n} группа API не ответила на discovery",
      few: "{n} группы API не ответили на discovery",
      many: "{n} групп API не ответили на discovery",
      other: "{n} группы API не ответили на discovery",
    },
    noObjectWhileLoading: {
      one: "В прочитанном объектов по запросу «{query}» нет; ещё загружается {n} вид.",
      few: "В прочитанном объектов по запросу «{query}» нет; ещё загружаются {n} вида.",
      many: "В прочитанном объектов по запросу «{query}» нет; ещё загружается {n} видов.",
      other:
        "В прочитанном объектов по запросу «{query}» нет; ещё загружаются {n} вида.",
    },
    noObjectInKinds: {
      one: "В {n} виде ресурсов, где искали, объектов по запросу «{query}» нет.",
      few: "В {n} видах ресурсов, где искали, объектов по запросу «{query}» нет.",
      many: "В {n} видах ресурсов, где искали, объектов по запросу «{query}» нет.",
      other:
        "В {n} вида ресурсов, где искали, объектов по запросу «{query}» нет.",
    },
    noObjectInKindsIn: {
      one: "В {scope} объектов по запросу «{query}» нет: искали в {n} виде ресурсов.",
      few: "В {scope} объектов по запросу «{query}» нет: искали в {n} видах ресурсов.",
      many: "В {scope} объектов по запросу «{query}» нет: искали в {n} видах ресурсов.",
      other:
        "В {scope} объектов по запросу «{query}» нет: искали в {n} вида ресурсов.",
    },
    noObjectOnClusters: {
      one: "Объектов по запросу «{query}» нет в тех видах ресурсов, где искали, на {n} кластере.",
      few: "Объектов по запросу «{query}» нет в тех видах ресурсов, где искали, на {n} кластерах.",
      many: "Объектов по запросу «{query}» нет в тех видах ресурсов, где искали, на {n} кластерах.",
      other:
        "Объектов по запросу «{query}» нет в тех видах ресурсов, где искали, на {n} кластера.",
    },
    otherKindsWereNotSearched: {
      one: "Ещё в {n} виде не искали.",
      few: "Ещё в {n} видах не искали.",
      many: "Ещё в {n} видах не искали.",
      other: "Ещё в {n} вида не искали.",
    },
    searchKindsToo: {
      one: "Искать ещё и в {n} виде",
      few: "Искать ещё и в {n} видах",
      many: "Искать ещё и в {n} видах",
      other: "Искать ещё и в {n} вида",
    },
    withFailed: "{total} · с ошибкой: {n}",
    conditions: {
      one: "{n} условие",
      few: "{n} условия",
      many: "{n} условий",
      other: "{n} условия",
    },
    ports: {
      one: "{n} порт",
      few: "{n} порта",
      many: "{n} портов",
      other: "{n} порта",
    },
    versions: {
      one: "{n} версия",
      few: "{n} версии",
      many: "{n} версий",
      other: "{n} версии",
    },
    versionsWithDeprecated: "{n} · {deprecated} устарели",
    slashReady: "{n}/{total} готовы",
    podsSayComingUp: "по подам: поднимаются, готово {ready} из {total}",
    podsSayFailing: "по подам: сбоит {failing}, готово {ready} из {total}",
    podsSayTerminating: {
      one: "по подам: {n} завершается, готово {ready} из {total}",
      few: "по подам: {n} завершаются, готово {ready} из {total}",
      many: "по подам: {n} завершаются, готово {ready} из {total}",
      other: "по подам: {n} завершаются, готово {ready} из {total}",
    },
    podsSayReady: "по подам: готово {ready} из {total}",
    readySummary: "готовы: {n}",
    notReadySummary: "не готовы: {n}",
    readyNotReadySummary: "готовы: {n} · не готовы: {notReady}",
    upToDateAvailable: "{updated} · {available}",
    replicasUpToDate: {
      one: "{n} обновлена",
      few: "{n} обновлены",
      many: "{n} обновлены",
      other: "{n} обновлены",
    },
    replicasAvailable: {
      one: "{n} доступна",
      few: "{n} доступны",
      many: "{n} доступны",
      other: "{n} доступны",
    },
    notReadyWord: "не готово",
    certificates: {
      one: "{n} сертификат",
      few: "{n} сертификата",
      many: "{n} сертификатов",
      other: "{n} сертификата",
    },
    externalSecrets: {
      one: "{n} ExternalSecret",
      few: "{n} ExternalSecret",
      many: "{n} ExternalSecret",
      other: "{n} ExternalSecret",
    },
    annotations: {
      one: "{n} аннотация",
      few: "{n} аннотации",
      many: "{n} аннотаций",
      other: "{n} аннотации",
    },
    clustersAnswered: "ответили {n} из {total}",
    podsReady: "готово {n} {of}",
    readyBetweenCrashes: {
      one: "из них {n} готов только между падениями",
      few: "из них {n} готовы только между падениями",
      many: "из них {n} готовы только между падениями",
      other: "из них {n} готовы только между падениями",
    },
    nodesReady: "готово {n} {of}",
    ofPods: {
      one: "из {n} пода",
      few: "из {n} подов",
      many: "из {n} подов",
      other: "из {n} подов",
    },
    ofNodes: {
      one: "из {n} узла",
      few: "из {n} узлов",
      many: "из {n} узлов",
      other: "из {n} узлов",
    },
    kindsNotLookedAt: {
      one: "{n} вид не проверялся",
      few: "{n} вида не проверялись",
      many: "{n} видов не проверялись",
      other: "{n} вида не проверялись",
    },
    moreNotDrawn: {
      one: "Ещё {n} адрес не показан, но счётчики выше учитывают всё.",
      few: "Ещё {n} адреса не показаны, но счётчики выше учитывают всё.",
      many: "Ещё {n} адресов не показаны, но счётчики выше учитывают всё.",
      other: "Ещё {n} адреса не показаны, но счётчики выше учитывают всё.",
    },
    restartsSoFar: {
      one: "уже {n} перезапуск",
      few: "уже {n} перезапуска",
      many: "уже {n} перезапусков",
      other: "уже {n} перезапуска",
    },
    olderLinesDropped: {
      one: "Отброшена {count} старая строка.",
      few: "Отброшено {count} старые строки.",
      many: "Отброшено {count} старых строк.",
      other: "Отброшено {count} старые строки.",
    },
    linesDroppedAroundKept: {
      one: "Вокруг замороженного интервала отброшена {count} строка.",
      few: "Вокруг замороженного интервала отброшено {count} строки.",
      many: "Вокруг замороженного интервала отброшено {count} строк.",
      other: "Вокруг замороженного интервала отброшено {count} строк.",
    },
    rowsStandFor: {
      one: "{n} строка представляет",
      few: "{n} строки представляют",
      many: "{n} строк представляют",
      other: "{n} строки представляют",
    },
    forLines: {
      one: "{count} строку.",
      few: "{count} строки.",
      many: "{count} строк.",
      other: "{count} строки.",
    },
    linesCopied: {
      one: "Скопирована {count} строка",
      few: "Скопировано {count} строки",
      many: "Скопировано {count} строк",
      other: "Скопировано {count} строки",
    },
    linesBufferedBehindLegend: {
      one: "За легендой в буфере {count} строка.",
      few: "За легендой в буфере {count} строки.",
      many: "За легендой в буфере {count} строк.",
      other: "За легендой в буфере {count} строки.",
    },
    linesKept: {
      one: "Оставлена {count} строка.",
      few: "Оставлено {count} строки.",
      many: "Оставлено {count} строк.",
      other: "Оставлено {count} строки.",
    },
    linesReceived: {
      one: "Получена {count} строка.",
      few: "Получено {count} строки.",
      many: "Получено {count} строк.",
      other: "Получено {count} строки.",
    },
    keys: {
      one: "{n} ключ",
      few: "{n} ключа",
      many: "{n} ключей",
      other: "{n} ключа",
    },
    items: {
      one: "{n} элемент",
      few: "{n} элемента",
      many: "{n} элементов",
      other: "{n} элемента",
    },
    fields: {
      one: "{n} поле",
      few: "{n} поля",
      many: "{n} полей",
      other: "{n} поля",
    },
    settingsMatch: {
      one: "{n} настройка подходит",
      few: "{n} настройки подходят",
      many: "{n} настроек подходит",
      other: "{n} настройки подходят",
    },
    routeRules: {
      one: "{n} маршрут",
      few: "{n} маршрута",
      many: "{n} маршрутов",
      other: "{n} маршрута",
    },
    paths: {
      one: "{n} путь",
      few: "{n} пути",
      many: "{n} путей",
      other: "{n} пути",
    },
    hosts: {
      one: "{n} хост",
      few: "{n} хоста",
      many: "{n} хостов",
      other: "{n} хоста",
    },
    resources: {
      one: "{n} ресурс",
      few: "{n} ресурса",
      many: "{n} ресурсов",
      other: "{n} ресурса",
    },
    releases: {
      one: "{n} релиз",
      few: "{n} релиза",
      many: "{n} релизов",
      other: "{n} релиза",
    },
    changesSeen: {
      one: "{n} замеченное изменение",
      few: "{n} замеченных изменения",
      many: "{n} замеченных изменений",
      other: "{n} замеченного изменения",
    },
    revisionCount: {
      one: "{n} ревизия",
      few: "{n} ревизии",
      many: "{n} ревизий",
      other: "{n} ревизии",
    },
    deliveryCount: {
      one: "{n} доставка",
      few: "{n} доставки",
      many: "{n} доставок",
      other: "{n} доставки",
    },
    contexts: {
      one: "{n} контекст",
      few: "{n} контекста",
      many: "{n} контекстов",
      other: "{n} контекста",
    },
    contextsMatching: {
      one: "{shown} из {n} контекста",
      few: "{shown} из {n} контекстов",
      many: "{shown} из {n} контекстов",
      other: "{shown} из {n} контекстов",
    },
    contextsFromFile: {
      one: "{n} контекст",
      few: "{n} контекста",
      other: "{n} контекстов",
    },
    apiGroups: {
      one: "{n} API-группа",
      few: "{n} API-группы",
      many: "{n} API-групп",
      other: "{n} API-группы",
    },
    loadBalancers: {
      one: "{n} балансировщик",
      few: "{n} балансировщика",
      many: "{n} балансировщиков",
      other: "{n} балансировщика",
    },
    queriesFailed: {
      one: "{n} запрос не удался",
      few: "{n} запроса не удались",
      many: "{n} запросов не удалось",
      other: "{n} запроса не удались",
    },
    failedPods: {
      one: "{n} упавший под",
      few: "{n} упавших пода",
      many: "{n} упавших подов",
      other: "{n} упавших пода",
    },
    summedOverPods: {
      one: "суммарно по {n} поду",
      few: "суммарно по {n} подам",
      many: "суммарно по {n} подам",
      other: "суммарно по {n} подам",
    },
    replicasWanted: {
      one: "требуемая реплика",
      few: "требуемые реплики",
      many: "требуемых реплик",
      other: "требуемой реплики",
    },
    completionsWanted: {
      one: "требуемое завершение",
      few: "требуемых завершения",
      many: "требуемых завершений",
      other: "требуемого завершения",
    },
    retryNoun: {
      one: "повтор",
      few: "повтора",
      many: "повторов",
      other: "повтора",
    },
    lineNoun: { one: "строка", few: "строки", many: "строк", other: "строки" },
    errorNoun: {
      one: "ошибка",
      few: "ошибки",
      many: "ошибок",
      other: "ошибки",
    },
    warningNoun: {
      one: "предупреждение",
      few: "предупреждения",
      many: "предупреждений",
      other: "предупреждения",
    },
    inSliceCount: {
      one: "в {n} срезе",
      few: "в {n} срезах",
      many: "в {n} срезах",
      other: "в {n} срезах",
    },
    ofTotalReady: "готово {n} из {total}",
    nRoutes: {
      one: "{n} маршрут",
      few: "{n} маршрута",
      many: "{n} маршрутов",
      other: "{n} маршрута",
    },
    nBarePods: {
      one: "{n} под без владельца",
      few: "{n} пода без владельца",
      many: "{n} подов без владельца",
      other: "{n} пода без владельца",
    },
    gwNotServingCount: {
      one: "{n} не обслуживается",
      few: "{n} не обслуживаются",
      many: "{n} не обслуживаются",
      other: "{n} не обслуживаются",
    },
    fromSets: {
      one: "(+{n} из наборов)",
      few: "(+{n} из наборов)",
      many: "(+{n} из наборов)",
      other: "(+{n} из наборов)",
    },
    gwBackendsAllExist: "Все {n} бэкенд-Service существуют, порты совпадают",
    scaleNow: {
      one: "Сейчас запущена {n} реплика.",
      few: "Сейчас запущено {n} реплики.",
      many: "Сейчас запущено {n} реплик.",
      other: "Сейчас запущено {n} реплики.",
    },
    scaleStarts: {
      one: "Запустится ещё {n} под.",
      few: "Запустится ещё {n} пода.",
      many: "Запустится ещё {n} подов.",
      other: "Запустится ещё {n} пода.",
    },
    scaleStops: {
      one: "Остановится {n} под.",
      few: "Остановится {n} пода.",
      many: "Остановится {n} подов.",
      other: "Остановится {n} пода.",
    },
    restartPods: {
      one: "{n} под",
      few: "{n} пода",
      many: "{n} подов",
      other: "{n} пода",
    },
    restartUnavailable: {
      one: "одновременно недоступно не больше {n} пода",
      few: "одновременно недоступно не больше {n} подов",
      many: "одновременно недоступно не больше {n} подов",
      other: "одновременно недоступно не больше {n} пода",
    },
    restartExtra: {
      one: "сверх заданного числа реплик запускается не больше {n} пода",
      few: "сверх заданного числа реплик запускается не больше {n} подов",
      many: "сверх заданного числа реплик запускается не больше {n} подов",
      other: "сверх заданного числа реплик запускается не больше {n} пода",
    },
    restartPlanRecreate: {
      one: "Сначала остановит {n} под, потом запустит замену: пока она не станет Ready, запросы обслуживать некому.",
      few: "Сначала остановит все {n} пода, потом запустит замену: пока новые поды не станут Ready, запросы обслуживать некому.",
      many: "Сначала остановит все {n} подов, потом запустит замену: пока новые поды не станут Ready, запросы обслуживать некому.",
      other:
        "Сначала остановит все {n} пода, потом запустит замену: пока новые поды не станут Ready, запросы обслуживать некому.",
    },
    restartOfNodes: {
      one: "{n} узла",
      few: "{n} узлов",
      many: "{n} узлов",
      other: "{n} узла",
    },
    needAttention: {
      one: "{n} требует внимания",
      few: "{n} требуют внимания",
      many: "{n} требуют внимания",
      other: "{n} требуют внимания",
    },
    unconfirmedByPods: {
      one: "{n} не проверен: поды не прочитаны",
      few: "{n} не проверены: поды не прочитаны",
      many: "{n} не проверены: поды не прочитаны",
      other: "{n} не проверены: поды не прочитаны",
    },
    gwParentUnresolved: {
      one: "называет родительский шлюз, который не удалось разрешить до Gateway.",
      few: "называют родительский шлюз, который не удалось разрешить до Gateway.",
      many: "называют родительский шлюз, который не удалось разрешить до Gateway.",
      other:
        "называют родительский шлюз, который не удалось разрешить до Gateway.",
    },
    gwMeshAlsoNames: {
      one: "также называет этот Service mesh-родителем, то есть GAMMA, мимо шлюзов.",
      few: "также называют этот Service mesh-родителем, то есть GAMMA, мимо шлюзов.",
      many: "также называют этот Service mesh-родителем, то есть GAMMA, мимо шлюзов.",
      other:
        "также называют этот Service mesh-родителем, то есть GAMMA, мимо шлюзов.",
    },
    gwEndpointsPublish: {
      one: "Эндпоинты публикуют {n} готовый",
      few: "Эндпоинты публикуют {n} готовых",
      many: "Эндпоинты публикуют {n} готовых",
      other: "Эндпоинты публикуют {n} готовых",
    },
  },
};
