use serde_json::Value;

// Only codes with a fixed vocabulary can be distinguished from a copied credential.
// Scaler names come from KEDA's pkg/scaling/scalers_builder.go.
pub(super) fn fixed_trigger_field(key: &str, value: &Value) -> bool {
    match key {
        "type" => matches!(
            value.as_str(),
            Some(
                "activemq"
                    | "apache-kafka"
                    | "arangodb"
                    | "artemis-queue"
                    | "aws-cloudwatch"
                    | "aws-dynamodb"
                    | "aws-dynamodb-streams"
                    | "aws-kinesis-stream"
                    | "aws-sqs-queue"
                    | "azure-app-insights"
                    | "azure-blob"
                    | "azure-cosmosdb"
                    | "azure-data-explorer"
                    | "azure-eventhub"
                    | "azure-log-analytics"
                    | "azure-monitor"
                    | "azure-pipelines"
                    | "azure-queue"
                    | "azure-servicebus"
                    | "beanstalkd"
                    | "cassandra"
                    | "clickhouse"
                    | "couchdb"
                    | "cpu"
                    | "cron"
                    | "datadog"
                    | "dynatrace"
                    | "elastic-forecast"
                    | "elasticsearch"
                    | "etcd"
                    | "external"
                    | "external-mock"
                    | "external-push"
                    | "forgejo-runner"
                    | "gcp-cloudtasks"
                    | "gcp-pubsub"
                    | "gcp-spanner"
                    | "gcp-stackdriver"
                    | "gcp-storage"
                    | "github-runner"
                    | "graphite"
                    | "huawei-cloudeye"
                    | "ibmmq"
                    | "influxdb"
                    | "kafka"
                    | "kubernetes-resource"
                    | "kubernetes-workload"
                    | "liiklus"
                    | "loki"
                    | "memory"
                    | "metrics-api"
                    | "mongodb"
                    | "mssql"
                    | "mysql"
                    | "nats-jetstream"
                    | "new-relic"
                    | "nsq"
                    | "opensearch"
                    | "openstack-metric"
                    | "openstack-swift"
                    | "postgresql"
                    | "predictkube"
                    | "prometheus"
                    | "pulsar"
                    | "rabbitmq"
                    | "redis"
                    | "redis-cluster"
                    | "redis-cluster-streams"
                    | "redis-sentinel"
                    | "redis-sentinel-streams"
                    | "redis-streams"
                    | "selenium-grid"
                    | "solace-direct-messaging"
                    | "solace-event-queue"
                    | "solarwinds"
                    | "solr"
                    | "splunk"
                    | "splunk-observability"
                    | "sumologic"
                    | "temporal"
            )
        ),
        "metricType" => matches!(
            value.as_str(),
            Some("Value" | "AverageValue" | "Utilization")
        ),
        "useCachedMetrics" => value.is_boolean(),
        _ => false,
    }
}

// A password may be numeric. Exempt only typed scaler controls from the search for copies.
pub(super) fn is_tuning_value(kind: Option<&str>, field: &str, value: &Value) -> bool {
    let Some(kind) = kind else {
        return false;
    };
    if matches!(kind, "external" | "external-push" | "") {
        return false;
    }
    let text = value.as_str().map(str::trim).unwrap_or_default();
    if kind == "rabbitmq" && field == "vhostName" && text == "/" {
        return true;
    }
    if kind == "rabbitmq" && field == "mode" {
        return matches!(
            text,
            "QueueLength"
                | "MessageRate"
                | "DeliverGetRate"
                | "PublishedToDeliveredRatio"
                | "ExpectedQueueConsumptionTime"
        );
    }
    if numeric_control(kind, field) {
        return value.is_number() || text.parse::<f64>().is_ok_and(f64::is_finite);
    }
    boolean_control(kind, field)
        && (value.is_boolean() || matches!(value.as_u64(), Some(0 | 1)) || is_bool_text(text))
}

// Built-in triggerMetadata controls from kedacore/keda pkg/scalers. IDs and unknown fields stay opaque.
fn numeric_control(kind: &str, field: &str) -> bool {
    matches!(
        (kind, field),
        ("activemq", "activationTargetQueueSize" | "targetQueueSize")
            | (
                "apache-kafka" | "kafka" | "nats-jetstream",
                "activationLagThreshold" | "lagThreshold"
            )
            | (
                "arangodb",
                "activationQueryValue" | "connectionLimit" | "queryValue"
            )
            | (
                "artemis-queue" | "aws-sqs-queue" | "azure-queue",
                "activationQueueLength" | "queueLength"
            )
            | (
                "aws-cloudwatch",
                "activationTargetMetricValue"
                    | "metricCollectionTime"
                    | "metricEndTimeOffset"
                    | "metricStatPeriod"
                    | "minMetricValue"
                    | "targetMetricValue"
            )
            | (
                "aws-dynamodb"
                    | "azure-app-insights"
                    | "azure-monitor"
                    | "elastic-forecast"
                    | "elasticsearch"
                    | "kubernetes-resource"
                    | "metrics-api"
                    | "mssql"
                    | "opensearch",
                "activationTargetValue" | "targetValue"
            )
            | (
                "aws-dynamodb-streams" | "aws-kinesis-stream",
                "activationShardCount" | "shardCount"
            )
            | ("azure-blob", "activationBlobCount" | "blobCount")
            | (
                "azure-cosmosdb",
                "activationChangeFeedLagThreshold" | "changeFeedLagThreshold"
            )
            | (
                "azure-data-explorer"
                    | "azure-log-analytics"
                    | "graphite"
                    | "loki"
                    | "new-relic"
                    | "predictkube"
                    | "prometheus",
                "activationThreshold" | "threshold"
            )
            | (
                "azure-eventhub",
                "activationUnprocessedEventThreshold"
                    | "stalePartitionInfoThreshold"
                    | "unprocessedEventThreshold"
            )
            | (
                "azure-pipelines",
                "activationTargetPipelinesQueueLength"
                    | "jobsToFetch"
                    | "targetPipelinesQueueLength"
            )
            | (
                "azure-servicebus",
                "activationMessageCount" | "messageCount"
            )
            | (
                "beanstalkd" | "kubernetes-workload",
                "activationValue" | "value"
            )
            | (
                "cassandra",
                "activationTargetQueryValue" | "protocolVersion" | "targetQueryValue"
            )
            | (
                "clickhouse",
                "activationTargetQueryValue" | "maxIdleConns" | "maxOpenConns" | "targetQueryValue"
            )
            | (
                "couchdb" | "mongodb" | "mysql",
                "activationQueryValue" | "queryValue"
            )
            | ("cpu" | "memory", "value")
            | ("cron", "desiredReplicas")
            | (
                "datadog",
                "activationQueryValue"
                    | "activationTargetValue"
                    | "age"
                    | "lastAvailablePointOffset"
                    | "metricUnavailableValue"
                    | "queryValue"
                    | "targetValue"
                    | "timeWindowOffset"
            )
            | (
                "dynatrace",
                "activationThreshold" | "queryPollingTries" | "queryTimeoutSeconds" | "threshold"
            )
            | (
                "etcd",
                "activationValue" | "value" | "watchProgressNotifyInterval"
            )
            | (
                "gcp-cloudtasks",
                "activationValue" | "filterDuration" | "value"
            )
            | ("gcp-pubsub", "activationValue" | "value" | "valueIfNull")
            | ("gcp-spanner" | "splunk", "activationValue" | "targetValue")
            | (
                "gcp-stackdriver",
                "activationTargetValue"
                    | "alignmentPeriodSeconds"
                    | "filterDuration"
                    | "targetValue"
                    | "valueIfNull"
            )
            | (
                "gcp-storage",
                "activationTargetObjectCount" | "maxBucketItemsToScan" | "targetObjectCount"
            )
            | ("github-runner", "maxPages" | "targetWorkflowQueueLength")
            | (
                "huawei-cloudeye",
                "activationTargetMetricValue" | "metricCollectionTime" | "targetMetricValue"
            )
            | ("ibmmq", "activationQueueDepth" | "queueDepth")
            | ("influxdb", "activationThresholdValue" | "thresholdValue")
            | (
                "liiklus",
                "activationLagThreshold" | "groupVersion" | "lagThreshold"
            )
            | ("nsq", "activationDepthThreshold" | "depthThreshold")
            | (
                "openstack-metric",
                "activationThreshold" | "granularity" | "threshold" | "timeout"
            )
            | (
                "openstack-swift",
                "activationObjectCount" | "objectCount" | "timeout"
            )
            | (
                "postgresql" | "solr",
                "activationTargetQueryValue" | "targetQueryValue"
            )
            | (
                "pulsar",
                "activationMsgBacklogThreshold" | "msgBacklogThreshold"
            )
            | (
                "rabbitmq",
                "activationValue" | "pageSize" | "queueLength" | "value"
            )
            | (
                "redis" | "redis-cluster" | "redis-sentinel",
                "activationListLength" | "databaseIndex" | "listLength"
            )
            | (
                "redis-cluster-streams" | "redis-sentinel-streams" | "redis-streams",
                "activationLagCount"
                    | "databaseIndex"
                    | "lagCount"
                    | "pendingEntriesCount"
                    | "streamLength"
            )
            | ("selenium-grid", "activationThreshold" | "nodeMaxSessions")
            | (
                "solace-direct-messaging",
                "activationAggregatedClientAverageTxByteRateTarget"
                    | "activationAggregatedClientAverageTxMsgRateTarget"
                    | "activationAggregatedClientTxByteRateTarget"
                    | "activationAggregatedClientTxMsgRateTarget"
                    | "aggregatedClientAverageTxByteRateTarget"
                    | "aggregatedClientAverageTxMsgRateTarget"
                    | "aggregatedClientTxByteRateTarget"
                    | "aggregatedClientTxMsgRateTarget"
                    | "queuedMessagesFactor"
            )
            | (
                "solace-event-queue",
                "activationMessageCountTarget"
                    | "activationMessageReceiveRateTarget"
                    | "activationMessageSpoolUsageTarget"
                    | "messageCountTarget"
                    | "messageReceiveRateTarget"
                    | "messageSpoolUsageTarget"
            )
            | (
                "solarwinds",
                "activationValue" | "intervalS" | "targetValue"
            )
            | (
                "splunk-observability",
                "activationTargetValue" | "duration" | "targetValue"
            )
            | (
                "sumologic",
                "activationThreshold" | "maxRetries" | "threshold"
            )
            | (
                "temporal",
                "activationTargetQueueSize" | "minConnectTimeout" | "targetQueueSize"
            )
    )
}

fn boolean_control(kind: &str, field: &str) -> bool {
    matches!(
        (kind, field),
        ("activemq", "usePost")
            | (
                "apache-kafka",
                "allowIdleConsumers"
                    | "ensureEvenDistributionOfPartitions"
                    | "excludePersistentLag"
                    | "limitToPartitionsWithLag"
                    | "scaleToZeroOnInvalidOffset"
            )
            | (
                "artemis-queue"
                    | "azure-log-analytics"
                    | "elastic-forecast"
                    | "ibmmq"
                    | "influxdb"
                    | "splunk",
                "unsafeSsl"
            )
            | ("aws-cloudwatch" | "azure-app-insights", "ignoreNullValues")
            | ("aws-sqs-queue", "scaleOnDelayed" | "scaleOnInFlight")
            | ("azure-blob", "recursive")
            | (
                "azure-pipelines",
                "caseInsensitiveDemandsProcessing"
                    | "fetchUnfinishedJobsOnly"
                    | "requireAllDemands"
                    | "requireAllDemandsAndIgnoreOthers"
                    | "scaleOnInFlight"
            )
            | ("azure-servicebus", "useRegex")
            | ("beanstalkd", "includeDelayed")
            | ("datadog", "useClusterAgentProxy")
            | (
                "elasticsearch" | "loki" | "prometheus" | "sumologic",
                "ignoreNullValues" | "unsafeSsl"
            )
            | ("forgejo-runner", "global")
            | (
                "github-runner",
                "enableEtags" | "matchUnlabeledJobsWithUnlabeledRunners" | "noDefaultLabels"
            )
            | (
                "kafka",
                "allowIdleConsumers"
                    | "ensureEvenDistributionOfPartitions"
                    | "excludePersistentLag"
                    | "fullMetadata"
                    | "limitToPartitionsWithLag"
                    | "scaleToZeroOnInvalidOffset"
                    | "unsafeSsl"
            )
            | ("kubernetes-workload", "groupByNode" | "onlyReadyPods")
            | (
                "metrics-api",
                "aggregateFromKubeServiceEndpoints"
                    | "includeUnreadyEndpoints"
                    | "unsafeSsl"
                    | "zeroOnNoReadyEndpoints"
            )
            | ("nats-jetstream", "useHttps")
            | ("new-relic", "noDataError")
            | ("nsq", "unsafeSsl" | "useHttps")
            | ("opensearch", "enableTLS" | "ignoreNullValues" | "unsafeSsl")
            | ("openstack-swift", "onlyFiles")
            | ("pulsar", "isPartitionedTopic")
            | (
                "rabbitmq",
                "excludeUnacknowledged" | "unsafeSsl" | "useRegex"
            )
            | (
                "redis"
                    | "redis-cluster"
                    | "redis-cluster-streams"
                    | "redis-sentinel"
                    | "redis-sentinel-streams"
                    | "redis-streams",
                "enableTLS" | "unsafeSsl"
            )
            | (
                "selenium-grid",
                "enableManagedDownloads" | "includeOngoingSessions" | "unsafeSsl"
            )
            | ("solace-direct-messaging", "unsafeSSL")
            | (
                "temporal",
                "enableTLS"
                    | "includeRunningWorkflowCount"
                    | "selectAllActive"
                    | "selectUnversioned"
                    | "unsafeSsl"
            )
    )
}

fn is_bool_text(text: &str) -> bool {
    matches!(
        text,
        "1" | "t" | "T" | "true" | "True" | "TRUE" | "0" | "f" | "F" | "false" | "False" | "FALSE"
    )
}

pub(super) fn pause_control(kind: &str, key: &str, text: &str) -> bool {
    match (kind, key.strip_prefix("autoscaling.keda.sh/")) {
        ("ScaledJob" | "ScaledObject", Some("paused"))
        | ("ScaledObject", Some("paused-scale-in" | "paused-scale-out")) => is_bool_text(text),
        ("ScaledObject", Some("paused-replicas")) => text.parse::<u32>().is_ok(),
        _ => false,
    }
}
