# AWS Emulator and Floci: service coverage

Compiled 2026-11-26 from the source trees: AWS Emulator at commit 7ce46e2 (`services/`, one crate per service) and Floci at commit 370b498 (`src/main/java/io/floci/aws/services/`). A service listed means its API is implemented to some degree, not that every operation or runtime behaviour works. Floci folder names are mapped to AWS service names (for example `elbv2` to `elasticloadbalancingv2`, `stepfunctions` to `sfn`); its internal folders (`floci`, `lambdamicrovms`, `lambdaweb`, `eventbridgev2`) are left out.

| | Services |
|---|---|
| AWS Emulator | 436 |
| Floci | 136 |
| In both | 134 |
| AWS Emulator only | 302 |
| Floci only | 2 |

## Services Archboard deploys

Runtime notes come from Archboard's own deploy and test runs against the AWS Emulator, the AWS Emulator's tracked issues (`issues/things-that-do-not-work/`), and reading Floci's source. "Control plane" means resources are created and described but no workload runs. "API implemented" means the service is present but its runtime behaviour has not been checked yet; Floci's runtime claims are from its source and README, not yet from a test run.

| Service | AWS name | AWS Emulator | Floci |
|---|---|---|---|
| API Gateway (REST, HTTP) | `apigateway / apigatewayv2` | APIs, routes, JWT authorizers; Lambda authorizer checks hang (tracked) | Yes, including REST Lambda and Cognito authorizers |
| Application Load Balancer | `elasticloadbalancingv2` | Control plane; targets never healthy, no traffic forwarded | Control plane plus traffic forwarding and health checks |
| Lambda | `lambda` | Runs code (cold starts, timeouts, concurrency) | Runs code in official Lambda runtime images (Docker) |
| ECS / Fargate | `ecs` | Control plane only; tasks never run (tracked) | Tasks run as Docker containers |
| EC2 | `ec2` | Control plane only | RunInstances starts containers |
| EKS | `eks` | API implemented | API implemented |
| SQS | `sqs` | Yes, including DLQ redrive and Lambda triggers | API implemented |
| SNS | `sns` | Yes, fan-out to subscribers | API implemented |
| EventBridge | `eventbridge` | Yes; some rule-target paths never fire (tracked) | API implemented |
| Kinesis Data Streams | `kinesis` | Yes | API implemented |
| Firehose | `firehose` | API implemented | API implemented |
| MSK | `kafka` | API implemented | API implemented |
| Amazon MQ | `mq` | API implemented | API implemented |
| Step Functions | `sfn` | Yes; activity tasks never enqueue (tracked) | API implemented |
| DynamoDB | `dynamodb` | Yes | API implemented |
| Aurora DSQL | `dsql` | API implemented | API implemented |
| RDS / Aurora | `rds` | Control plane | API implemented |
| ElastiCache | `elasticache` | Control plane | API implemented |
| OpenSearch Serverless | `opensearchserverless` | API implemented | Not listed (OpenSearch domains only) |
| S3 | `s3` | Yes | API implemented |
| EFS | `efs` | API implemented | API implemented |
| CloudFront | `cloudfront` | Control plane | API implemented |
| Route 53 | `route53` | Yes | API implemented |
| AWS WAF | `wafv2` | Control plane | API implemented |
| Cognito user pools | `cognitoidentityprovider` | Yes | API implemented |
| Secrets Manager | `secretsmanager` | Yes; RotateSecret is a stub (tracked) | Yes, rotation invokes the rotation Lambda |
| KMS | `kms` | API implemented | API implemented |
| IAM | `iam` | Yes, enforced between resources | API implemented |
| CloudWatch metrics and alarms | `cloudwatch` | Yes | API implemented |
| CloudWatch Logs | `logs` | Yes | API implemented |
| X-Ray | `xray` | Yes | API implemented |
| SES | `sesv2` | API implemented | API implemented |
| AppSync | `appsync` | API implemented | API implemented |
| Bedrock runtime | `bedrockruntime` | Emulated, constant reply | Dummy replies |
| Bedrock AgentCore | `bedrockagentcore / control` | Control plane; InvokeAgentRuntime is a stub (tracked) | API implemented |
| Fault Injection Service | `fis` | API implemented | Yes, including API-fault injection |

## Every service

| AWS service | AWS Emulator | Floci |
|---|:---:|:---:|
| `accessanalyzer` | ✓ | ✓ |
| `account` | ✓ | ✓ |
| `accountaccess` | ✓ |  |
| `accountaccessruntime` | ✓ |  |
| `acm` | ✓ | ✓ |
| `acmpca` | ✓ |  |
| `agentregistry` | ✓ |  |
| `agentregistrycontrol` | ✓ |  |
| `aiops` | ✓ |  |
| `amp` | ✓ | ✓ |
| `amplify` | ✓ |  |
| `amplifybackend` | ✓ |  |
| `amplifyuibuilder` | ✓ |  |
| `apigateway` | ✓ | ✓ |
| `apigatewaymanagementapi` | ✓ |  |
| `apigatewayv2` | ✓ | ✓ |
| `appconfig` | ✓ | ✓ |
| `appconfigdata` | ✓ |  |
| `appfabric` | ✓ |  |
| `appflow` | ✓ |  |
| `appintegrations` | ✓ | ✓ |
| `applicationautoscaling` | ✓ | ✓ |
| `applicationcostprofiler` | ✓ |  |
| `applicationdiscoveryservice` | ✓ |  |
| `applicationinsights` | ✓ |  |
| `applicationsignals` | ✓ |  |
| `appmesh` | ✓ |  |
| `apprunner` | ✓ |  |
| `appstream` | ✓ |  |
| `appsync` | ✓ | ✓ |
| `arcregionswitch` | ✓ |  |
| `arczonalshift` | ✓ |  |
| `artifact` | ✓ |  |
| `athena` | ✓ | ✓ |
| `auditmanager` | ✓ |  |
| `autoscaling` | ✓ | ✓ |
| `autoscalingplans` | ✓ |  |
| `b2bi` | ✓ |  |
| `backup` | ✓ | ✓ |
| `backupgateway` | ✓ |  |
| `backupsearch` | ✓ |  |
| `batch` | ✓ | ✓ |
| `bcmdashboards` | ✓ |  |
| `bcmdataexports` | ✓ | ✓ |
| `bcmpricingcalculator` | ✓ | ✓ |
| `bcmrecommendedactions` | ✓ |  |
| `bedrock` | ✓ | ✓ |
| `bedrockagent` | ✓ |  |
| `bedrockagentcore` | ✓ | ✓ |
| `bedrockagentcorecontrol` | ✓ | ✓ |
| `bedrockagentruntime` | ✓ |  |
| `bedrockdataautomation` | ✓ |  |
| `bedrockdataautomationruntime` | ✓ |  |
| `bedrockruntime` | ✓ | ✓ |
| `billing` | ✓ |  |
| `billingconductor` | ✓ |  |
| `braket` | ✓ |  |
| `budgets` | ✓ | ✓ |
| `chatbot` | ✓ |  |
| `chime` | ✓ |  |
| `chimesdkidentity` | ✓ |  |
| `chimesdkmediapipelines` | ✓ |  |
| `chimesdkmeetings` | ✓ |  |
| `chimesdkmessaging` | ✓ |  |
| `chimesdkvoice` | ✓ |  |
| `cleanrooms` | ✓ |  |
| `cleanroomsml` | ✓ |  |
| `cloud9` | ✓ |  |
| `cloudcontrol` | ✓ | ✓ |
| `clouddirectory` | ✓ |  |
| `cloudformation` | ✓ | ✓ |
| `cloudfront` | ✓ | ✓ |
| `cloudfrontkeyvaluestore` | ✓ |  |
| `cloudhsm` | ✓ |  |
| `cloudhsmv2` | ✓ | ✓ |
| `cloudsearch` | ✓ |  |
| `cloudsearchdomain` | ✓ |  |
| `cloudtrail` | ✓ | ✓ |
| `cloudtraildata` | ✓ |  |
| `cloudwatch` | ✓ | ✓ |
| `cloudwatchevents` | ✓ |  |
| `cloudwatchlogs` | ✓ |  |
| `cloudwatchomni` | ✓ |  |
| `codeartifact` | ✓ | ✓ |
| `codebuild` | ✓ | ✓ |
| `codecatalyst` | ✓ |  |
| `codecommit` | ✓ |  |
| `codeconnections` | ✓ |  |
| `codedeploy` | ✓ | ✓ |
| `codeguruprofiler` | ✓ |  |
| `codegurureviewer` | ✓ | ✓ |
| `codegurusecurity` | ✓ |  |
| `codepipeline` | ✓ | ✓ |
| `codestarconnections` | ✓ |  |
| `codestarnotifications` | ✓ |  |
| `cognitoidentity` | ✓ | ✓ |
| `cognitoidentityprovider` | ✓ | ✓ |
| `cognitosync` | ✓ |  |
| `comprehend` | ✓ | ✓ |
| `comprehendmedical` | ✓ |  |
| `computeoptimizer` | ✓ |  |
| `computeoptimizerautomation` | ✓ |  |
| `configservice` | ✓ | ✓ |
| `connect` | ✓ | ✓ |
| `connectcampaigns` | ✓ |  |
| `connectcampaignsv2` | ✓ |  |
| `connectcases` | ✓ |  |
| `connectcontactlens` | ✓ |  |
| `connecthealth` | ✓ |  |
| `connectparticipant` | ✓ |  |
| `continuum` | ✓ |  |
| `controlcatalog` | ✓ | ✓ |
| `controltower` | ✓ | ✓ |
| `costandusagereportservice` | ✓ | ✓ |
| `costexplorer` | ✓ | ✓ |
| `costoptimizationhub` | ✓ |  |
| `customerprofiles` | ✓ |  |
| `databasemigrationservice` | ✓ | ✓ |
| `databrew` | ✓ |  |
| `dataexchange` | ✓ |  |
| `datapipeline` | ✓ |  |
| `datasync` | ✓ | ✓ |
| `datazone` | ✓ |  |
| `dax` | ✓ |  |
| `deadline` | ✓ |  |
| `detective` | ✓ | ✓ |
| `devicefarm` | ✓ |  |
| `devopsagent` | ✓ |  |
| `devopsguru` | ✓ |  |
| `directconnect` | ✓ |  |
| `directoryservice` | ✓ |  |
| `directoryservicedata` | ✓ |  |
| `dlm` | ✓ | ✓ |
| `docdb` | ✓ | ✓ |
| `docdbelastic` | ✓ |  |
| `drs` | ✓ |  |
| `dsql` | ✓ | ✓ |
| `dynamodb` | ✓ | ✓ |
| `dynamodbstreams` | ✓ |  |
| `ebs` | ✓ |  |
| `ec2` | ✓ | ✓ |
| `ec2instanceconnect` | ✓ | ✓ |
| `ecr` | ✓ | ✓ |
| `ecrpublic` | ✓ |  |
| `ecs` | ✓ | ✓ |
| `efs` | ✓ | ✓ |
| `eks` | ✓ | ✓ |
| `eksauth` | ✓ |  |
| `elasticache` | ✓ | ✓ |
| `elasticbeanstalk` | ✓ | ✓ |
| `elasticloadbalancing` | ✓ | ✓ |
| `elasticloadbalancingv2` | ✓ | ✓ |
| `elasticsearchservice` | ✓ |  |
| `elementalinference` | ✓ |  |
| `emr` | ✓ | ✓ |
| `emrcontainers` | ✓ | ✓ |
| `emrserverless` | ✓ | ✓ |
| `endusermessaging` | ✓ |  |
| `entityresolution` | ✓ |  |
| `eventbridge` | ✓ | ✓ |
| `eventbridgev2` | ✓ |  |
| `evs` | ✓ |  |
| `firehose` | ✓ | ✓ |
| `fis` | ✓ | ✓ |
| `fms` | ✓ |  |
| `forecast` | ✓ |  |
| `forecastquery` | ✓ |  |
| `frauddetector` | ✓ |  |
| `freetier` | ✓ |  |
| `fsx` | ✓ |  |
| `gamelift` | ✓ |  |
| `gameliftstreams` | ✓ |  |
| `geomaps` | ✓ |  |
| `geoplaces` | ✓ |  |
| `georoutes` | ✓ |  |
| `glacier` | ✓ |  |
| `globalaccelerator` | ✓ | ✓ |
| `glue` | ✓ | ✓ |
| `grafana` | ✓ |  |
| `greengrass` | ✓ |  |
| `greengrassv2` | ✓ |  |
| `groundstation` | ✓ |  |
| `guardduty` | ✓ | ✓ |
| `health` | ✓ |  |
| `healthlake` | ✓ |  |
| `iam` | ✓ | ✓ |
| `iamtoolbox` | ✓ |  |
| `identitystore` | ✓ | ✓ |
| `imagebuilder` | ✓ |  |
| `inspector` | ✓ |  |
| `inspector2` | ✓ | ✓ |
| `inspectorscan` | ✓ |  |
| `interconnect` | ✓ |  |
| `internetmonitor` | ✓ |  |
| `invoicing` | ✓ |  |
| `iot` | ✓ | ✓ |
| `iotdataplane` | ✓ |  |
| `iotdeviceadvisor` | ✓ |  |
| `iotfleetwise` | ✓ |  |
| `iotjobsdataplane` | ✓ |  |
| `iotmanagedintegrations` | ✓ |  |
| `iotsecuretunneling` | ✓ |  |
| `iotsitewise` | ✓ |  |
| `iotthingsgraph` | ✓ |  |
| `iottwinmaker` | ✓ |  |
| `iotwireless` | ✓ |  |
| `ivs` | ✓ |  |
| `ivschat` | ✓ |  |
| `ivsrealtime` | ✓ |  |
| `kafka` | ✓ | ✓ |
| `kafkaconnect` | ✓ |  |
| `kendra` | ✓ |  |
| `kendraranking` | ✓ |  |
| `keyspaces` | ✓ |  |
| `keyspacesstreams` | ✓ |  |
| `kinesis` | ✓ | ✓ |
| `kinesisanalytics` | ✓ | ✓ |
| `kinesisanalyticsv2` | ✓ |  |
| `kinesisvideo` | ✓ |  |
| `kinesisvideoarchivedmedia` | ✓ |  |
| `kinesisvideomedia` | ✓ |  |
| `kinesisvideosignaling` | ✓ |  |
| `kinesisvideowebrtcstorage` | ✓ |  |
| `kms` | ✓ | ✓ |
| `lakeformation` | ✓ | ✓ |
| `lambda` | ✓ | ✓ |
| `lambdacore` | ✓ |  |
| `lambdamicrovms` | ✓ |  |
| `lambdaweb` | ✓ |  |
| `launchwizard` | ✓ |  |
| `lexmodelbuildingservice` | ✓ |  |
| `lexmodelsv2` | ✓ |  |
| `lexruntimeservice` | ✓ |  |
| `lexruntimev2` | ✓ |  |
| `licensemanager` | ✓ |  |
| `licensemanagerlinuxsubscriptions` | ✓ |  |
| `licensemanagerusersubscriptions` | ✓ |  |
| `lightsail` | ✓ | ✓ |
| `location` | ✓ |  |
| `lookoutequipment` | ✓ |  |
| `m2` | ✓ |  |
| `machinelearning` | ✓ |  |
| `macie2` | ✓ | ✓ |
| `mailmanager` | ✓ |  |
| `managedblockchain` | ✓ |  |
| `managedblockchainquery` | ✓ |  |
| `marketplaceagreement` | ✓ |  |
| `marketplacecatalog` | ✓ | ✓ |
| `marketplacecommerceanalytics` | ✓ |  |
| `marketplacedeployment` | ✓ |  |
| `marketplacediscovery` | ✓ |  |
| `marketplaceentitlementservice` | ✓ |  |
| `marketplacemetering` | ✓ |  |
| `marketplacereporting` | ✓ |  |
| `mediaconnect` | ✓ |  |
| `mediaconvert` | ✓ |  |
| `medialive` | ✓ |  |
| `mediapackage` | ✓ |  |
| `mediapackagev2` | ✓ |  |
| `mediapackagevod` | ✓ |  |
| `mediastore` | ✓ |  |
| `mediastoredata` | ✓ |  |
| `mediatailor` | ✓ |  |
| `medicalimaging` | ✓ |  |
| `memorydb` | ✓ | ✓ |
| `mgn` | ✓ |  |
| `migrationhub` | ✓ |  |
| `migrationhubconfig` | ✓ |  |
| `migrationhuborchestrator` | ✓ |  |
| `migrationhubrefactorspaces` | ✓ |  |
| `migrationhubstrategy` | ✓ |  |
| `mpa` | ✓ |  |
| `mq` | ✓ | ✓ |
| `mturk` | ✓ |  |
| `mwaa` | ✓ | ✓ |
| `mwaaserverless` | ✓ |  |
| `neptune` | ✓ | ✓ |
| `neptunedata` | ✓ |  |
| `neptunegraph` | ✓ |  |
| `networkfirewall` | ✓ | ✓ |
| `networkflowmonitor` | ✓ |  |
| `networkmanager` | ✓ |  |
| `networkmonitor` | ✓ |  |
| `networksecuritymanager` | ✓ |  |
| `notifications` | ✓ |  |
| `notificationscontacts` | ✓ |  |
| `novaact` | ✓ |  |
| `oam` | ✓ | ✓ |
| `observabilityadmin` | ✓ |  |
| `odb` | ✓ |  |
| `omics` | ✓ |  |
| `opensearch` | ✓ | ✓ |
| `opensearchserverless` | ✓ |  |
| `organizations` | ✓ | ✓ |
| `osis` | ✓ |  |
| `outposts` | ✓ |  |
| `partnercentralaccount` | ✓ |  |
| `partnercentralbenefits` | ✓ |  |
| `partnercentralchannel` | ✓ |  |
| `partnercentralrevenuemeasurement` | ✓ |  |
| `partnercentralselling` | ✓ |  |
| `paymentcryptography` | ✓ | ✓ |
| `paymentcryptographydata` | ✓ |  |
| `pcaconnectorad` | ✓ |  |
| `pcaconnectorscep` | ✓ |  |
| `pcs` | ✓ |  |
| `personalize` | ✓ |  |
| `personalizeevents` | ✓ |  |
| `personalizeruntime` | ✓ |  |
| `pi` | ✓ |  |
| `pinpoint` | ✓ |  |
| `pinpointemail` | ✓ |  |
| `pinpointsmsvoice` | ✓ |  |
| `pinpointsmsvoicev2` | ✓ |  |
| `pipes` | ✓ | ✓ |
| `polly` | ✓ |  |
| `pricing` | ✓ | ✓ |
| `pricingplanmanager` | ✓ |  |
| `proton` | ✓ |  |
| `qapps` | ✓ |  |
| `qbusiness` | ✓ |  |
| `qconnect` | ✓ |  |
| `quicksight` | ✓ | ✓ |
| `ram` | ✓ | ✓ |
| `rbin` | ✓ |  |
| `rds` | ✓ | ✓ |
| `rdsdata` | ✓ | ✓ |
| `redshift` | ✓ | ✓ |
| `redshiftdata` | ✓ | ✓ |
| `redshiftserverless` | ✓ | ✓ |
| `rekognition` | ✓ | ✓ |
| `repostspace` | ✓ |  |
| `resiliencehub` | ✓ |  |
| `resiliencehubv2` | ✓ |  |
| `resourceexplorer2` | ✓ | ✓ |
| `resourcegroups` | ✓ | ✓ |
| `resourcegroupstaggingapi` | ✓ | ✓ |
| `rolesanywhere` | ✓ |  |
| `route53` | ✓ | ✓ |
| `route53domains` | ✓ |  |
| `route53globalresolver` | ✓ |  |
| `route53profiles` | ✓ |  |
| `route53recoverycluster` | ✓ |  |
| `route53recoverycontrolconfig` | ✓ |  |
| `route53recoveryreadiness` | ✓ |  |
| `route53resolver` | ✓ | ✓ |
| `rtbfabric` | ✓ |  |
| `rum` | ✓ | ✓ |
| `s3` | ✓ | ✓ |
| `s3control` | ✓ |  |
| `s3files` | ✓ |  |
| `s3outposts` | ✓ |  |
| `s3tables` | ✓ | ✓ |
| `s3vectors` | ✓ | ✓ |
| `sagemaker` | ✓ | ✓ |
| `sagemakera2iruntime` | ✓ |  |
| `sagemakeredge` | ✓ |  |
| `sagemakerfeaturestoreruntime` | ✓ |  |
| `sagemakergeospatial` | ✓ |  |
| `sagemakerjobruntime` | ✓ |  |
| `sagemakermetrics` | ✓ |  |
| `sagemakerruntime` | ✓ |  |
| `sagemakerruntimehttp2` | ✓ |  |
| `sagemakertrainingsessionruntime` | ✓ |  |
| `savingsplans` | ✓ |  |
| `scheduler` | ✓ | ✓ |
| `schemas` | ✓ |  |
| `secretsmanager` | ✓ | ✓ |
| `securityadmin` |  | ✓ |
| `securityagent` | ✓ |  |
| `securityhub` | ✓ | ✓ |
| `securityir` | ✓ |  |
| `securitylake` | ✓ |  |
| `serverlessapplicationrepository` | ✓ |  |
| `servicecatalog` | ✓ | ✓ |
| `servicecatalogappregistry` | ✓ |  |
| `servicediscovery` | ✓ | ✓ |
| `servicequotas` | ✓ | ✓ |
| `ses` | ✓ | ✓ |
| `sesv2` | ✓ |  |
| `sfn` | ✓ | ✓ |
| `shield` | ✓ |  |
| `signer` | ✓ | ✓ |
| `signerdata` | ✓ |  |
| `signin` | ✓ | ✓ |
| `simpledbv2` | ✓ |  |
| `snowball` | ✓ |  |
| `snowdevicemanagement` | ✓ |  |
| `sns` | ✓ | ✓ |
| `socialmessaging` | ✓ |  |
| `sqs` | ✓ | ✓ |
| `ssm` | ✓ | ✓ |
| `ssmcontacts` | ✓ |  |
| `ssmguiconnect` | ✓ |  |
| `ssmincidents` | ✓ |  |
| `ssmmessages` |  | ✓ |
| `ssmquicksetup` | ✓ |  |
| `ssmsap` | ✓ |  |
| `sso` | ✓ | ✓ |
| `ssoadmin` | ✓ | ✓ |
| `ssooidc` | ✓ | ✓ |
| `storagegateway` | ✓ |  |
| `sts` | ✓ |  |
| `supplychain` | ✓ |  |
| `support` | ✓ |  |
| `supportapp` | ✓ |  |
| `supportauthz` | ✓ |  |
| `sustainability` | ✓ |  |
| `swf` | ✓ | ✓ |
| `synthetics` | ✓ |  |
| `taxsettings` | ✓ |  |
| `textract` | ✓ | ✓ |
| `timestreaminfluxdb` | ✓ | ✓ |
| `timestreamquery` | ✓ |  |
| `timestreamwrite` | ✓ |  |
| `transcribe` | ✓ | ✓ |
| `transcribestreaming` | ✓ |  |
| `transfer` | ✓ | ✓ |
| `translate` | ✓ | ✓ |
| `trustedadvisor` | ✓ |  |
| `uxc` | ✓ |  |
| `verifiedpermissions` | ✓ | ✓ |
| `voiceid` | ✓ |  |
| `vpclattice` | ✓ |  |
| `waf` | ✓ |  |
| `wafregional` | ✓ |  |
| `wafv2` | ✓ | ✓ |
| `wellarchitected` | ✓ |  |
| `wickr` | ✓ |  |
| `wisdom` | ✓ |  |
| `workdocs` | ✓ |  |
| `workmail` | ✓ |  |
| `workmailmessageflow` | ✓ |  |
| `workspaces` | ✓ |  |
| `workspacesinstances` | ✓ |  |
| `workspacesthinclient` | ✓ |  |
| `workspacesweb` | ✓ |  |
| `xray` | ✓ | ✓ |
