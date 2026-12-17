package com.example.api.config;

import org.junit.jupiter.api.Test;
import org.springframework.boot.autoconfigure.AutoConfigurations;
import org.springframework.boot.autoconfigure.mail.MailSenderAutoConfiguration;
import org.springframework.boot.test.context.runner.ApplicationContextRunner;
import org.springframework.mail.javamail.JavaMailSender;
import org.springframework.mail.javamail.JavaMailSenderImpl;

import static org.assertj.core.api.Assertions.assertThat;

class DevMailConfigTest {
    private final ApplicationContextRunner contextRunner = new ApplicationContextRunner()
            .withUserConfiguration(DevMailConfig.class)
            .withConfiguration(AutoConfigurations.of(MailSenderAutoConfiguration.class))
            .withPropertyValues("spring.profiles.active=dev");

    @Test
    void configuredSmtpUsesBootMailSender() {
        contextRunner.withPropertyValues(
                "spring.mail.host=127.0.0.1",
                "spring.mail.port=11025",
                "spring.mail.properties.mail.smtp.connectiontimeout=5000"
        ).run(context -> {
            assertThat(context).hasSingleBean(JavaMailSender.class);
            JavaMailSenderImpl sender = context.getBean(JavaMailSenderImpl.class);
            assertThat(sender.getHost()).isEqualTo("127.0.0.1");
            assertThat(sender.getPort()).isEqualTo(11025);
            assertThat(sender.getJavaMailProperties()).containsEntry("mail.smtp.connectiontimeout", "5000");
        });
    }

    @Test
    void unconfiguredDevContextStillHasFallback() {
        contextRunner.run(context -> {
            assertThat(context).hasSingleBean(JavaMailSender.class);
            assertThat(context.getBean(JavaMailSenderImpl.class).getHost()).isNull();
        });
    }
}
